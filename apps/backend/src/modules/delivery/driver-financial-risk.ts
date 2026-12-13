import { ACTIVE_DELIVERY_CONDITION } from './driver-capacity';
type Db = { query(sql: string, params?: unknown[]): Promise<any> };
export const RISK_KEYS = ['DRIVER_CASH_WARNING_MINOR','DRIVER_CASH_CAP_MINOR','DRIVER_ALLOWANCE_CAP_MINOR'] as const;
export async function driverRiskLimits(db: Db) {
  const rows: Array<{key:string;value:unknown}> = await db.query(
    'SELECT key,value FROM business_config WHERE key=ANY($1::text[]) AND deleted_at IS NULL',[RISK_KEYS]);
  const get=(key:string):number|null=>{
    const value=rows.find(r=>r.key===key)?.value;
    return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
  };
  return {warningMinor:get(RISK_KEYS[0]),capMinor:get(RISK_KEYS[1]),allowanceCapMinor:get(RISK_KEYS[2])};
}

/**
 * Dispatch risk, not a new settlement formula.
 *
 * Owner decision 2026-12-07: the warning limit and the hard cap are measured on what the driver owes HATLY — Hatly's commissions (and
 * any change he kept) — never on the value of the orders. The driver pays the stores from the customer's cash at pickup, so the goods
 * money passes through his hands and is not Hatly's exposure.
 *  - Delivered, not yet closed: per order, what the closing will ask him to pay Hatly, by the same rule as the courier closing
 *    (courier-settlement-math.ts): cash collected − goods paid to the stores (after a discount the store pays) − his own delivery
 *    earnings + change kept; for a prepaid order, minus the goods Hatly owes him back. Summed per driver (an amount Hatly owes him
 *    lowers what he owes), never below 0. Before the commission is recorded his earnings count as 0 (cautious).
 *    Plus the daily cash float (allowance) he still holds — his net balance with Hatly, as on the driver balance screen (owner 2026-12-07).
 *  - Closed, not yet paid: what is left of each closing he has to pay (unchanged).
 *  - Active cash orders (and the candidate order): Hatly's expected commission on the delivery fee, at the driver's own rate.
 */
export async function driverCashExposure(db:Db, driverId:string, candidateOrderId:string|null=null) {
  const [r] = await db.query(`SELECT
    greatest(0, coalesce((
      SELECT sum(CASE WHEN x.cod
                   THEN (x.cash - least(x.goods, x.cash)) - (x.goods - least(x.goods, x.cash)) - x.earnings + x.change_kept
                   ELSE x.change_kept - x.earnings - x.goods END)
        FROM (
          SELECT o.payment_method::text IN ('COD','PAY_AT_DELIVERY') AS cod,
                 CASE WHEN o.payment_method::text IN ('COD','PAY_AT_DELIVERY') THEN coalesce(o.amount_due_minor,o.total_minor,0) ELSE 0 END AS cash,
                 coalesce((SELECT sum(greatest(0, s.subtotal_minor - coalesce(s.store_paid_discount_minor,0))) FROM order_vendor_segments s WHERE s.order_id=o.id AND s.deleted_at IS NULL
                   AND s.group_type='CATALOG' AND s.vendor_branch_id IS NOT NULL AND s.status<>'CANCELLED'),0)
                 + coalesce((SELECT sum(p.amount_minor) FROM ad_hoc_purchase_records p JOIN order_items i ON i.id=p.order_item_id
                   JOIN order_vendor_segments g ON g.id=i.order_vendor_segment_id
                   WHERE g.order_id=o.id AND g.group_type='AD_HOC_SERVICE' AND g.status<>'CANCELLED' AND g.deleted_at IS NULL),0) AS goods,
                 coalesce((SELECT sum(c.remainder_amount_minor) FROM driver_cash_remainders c
                   WHERE c.order_id=o.id AND c.status IN ('APPROVED','PENDING_REVIEW')),0) AS change_kept,
                 coalesce((SELECT (e.rate_snapshot->>'baseAmountMinor')::bigint - e.amount_minor FROM financial_events e
                   WHERE e.order_id=o.id AND e.driver_id=$1 AND e.type='DRIVER_COMMISSION_RECOGNIZED' AND e.deleted_at IS NULL LIMIT 1),0) AS earnings
            FROM deliveries d JOIN orders o ON o.id=d.order_id
           WHERE d.driver_id=$1 AND d.deleted_at IS NULL AND o.deleted_at IS NULL AND o.status='DELIVERED'
             AND NOT EXISTS(SELECT 1 FROM driver_settlement_period_orders so WHERE so.order_id=o.id)
             AND NOT EXISTS(SELECT 1 FROM driver_settlement_periods p WHERE p.driver_id=$1 AND p.method_version=1 AND p.status='CLOSED' AND p.deleted_at IS NULL
               AND EXISTS(SELECT 1 FROM financial_events e WHERE e.order_id=o.id AND e.driver_id=$1 AND e.type IN ('DRIVER_COMMISSION_RECOGNIZED','DRIVER_REIMBURSEMENT_OWED') AND e.created_at>=p.period_start AND e.created_at<p.period_end))
        ) x
    ),0)
    -- owner 2026-12-07: the driver's net balance with Hatly, as on his balance screen — the daily cash float he holds is owed too
    + coalesce((SELECT sum(a.amount_minor) FROM driver_allowances a WHERE a.driver_id=$1 AND a.status='OUT'),0)) AS unclosed,
    coalesce((
      SELECT sum(greatest(0,-p.net_payable_minor-coalesce((SELECT sum(s.amount_minor) FROM settlement_payments s
        WHERE s.driver_period_id=p.id AND s.status='RECORDED'),0)))
      FROM driver_settlement_periods p WHERE p.driver_id=$1 AND p.status='CLOSED' AND p.deleted_at IS NULL AND p.net_payable_minor<0
    ),0) AS closed_uncollected,
    coalesce((
      SELECT sum(round(coalesce(o.delivery_fee_minor,0) * coalesce(dr.commission_rate_basis_points,0) / 10000.0))
        FROM deliveries d JOIN orders o ON o.id=d.order_id JOIN drivers dr ON dr.id=d.driver_id
      WHERE d.driver_id=$1 AND d.deleted_at IS NULL AND o.deleted_at IS NULL AND o.id IS DISTINCT FROM $2::uuid
        AND o.payment_method::text IN ('COD','PAY_AT_DELIVERY') AND ${ACTIVE_DELIVERY_CONDITION('d','o')}
    ),0) AS reserved,
    coalesce((SELECT round(coalesce(o.delivery_fee_minor,0) * coalesce((SELECT commission_rate_basis_points FROM drivers WHERE id=$1),0) / 10000.0)
       FROM orders o WHERE o.id=$2::uuid AND o.payment_method::text IN ('COD','PAY_AT_DELIVERY')),0) AS candidate`,[driverId,candidateOrderId]);
  const unclosedMinor=Number(r?.unclosed??0),closedUncollectedMinor=Number(r?.closed_uncollected??0);
  const outstandingMinor=unclosedMinor+closedUncollectedMinor;
  const reservedMinor=Number(r?.reserved??0),candidateMinor=Number(r?.candidate??0);
  return {unclosedMinor,closedUncollectedMinor,outstandingMinor,reservedMinor,candidateMinor,projectedMinor:outstandingMinor+reservedMinor+candidateMinor};
}
export function cashCapBlocks(cap:number|null, outstanding:number, projected:number):boolean {
  return cap!==null&&(outstanding>=cap||projected>cap);
}
/** Invoke under the existing per-driver row lock on every assignment path. */
export async function canTakeFinancialRisk(db:Db,driverId:string,orderId:string):Promise<boolean>{
  const {capMinor}=await driverRiskLimits(db);
  if(capMinor===null)return true;
  const e=await driverCashExposure(db,driverId,orderId);
  return !cashCapBlocks(capMinor,e.outstandingMinor,e.projectedMinor);
}
