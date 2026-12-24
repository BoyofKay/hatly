'use client';

import { resolveMediaUrl } from '@/lib/media-url';
import { useRef, useState } from 'react';
import { Badge, Button, Card, LabeledInput, LabeledSelect, LabeledTextarea, Modal, PageHeader } from '../../../components/ui';
import { LinkPicker } from '../../../components/marketing/LinkPicker';
import { useApi } from '../../../lib/ui/api';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { apiClient } from '../../../lib/api/client';
import { apiErrorMessage } from '../../../lib/api/errors';

/**
 * PD-059 (owner 2026-12-24): Messages & campaigns → Automatic messages. Each message has its own switch, timing, Arabic and English
 * text, picture, link and a test send; the settings at the top hold the daily limit, the quiet hours and "pause all".
 */
type Rule = {
  key: string; enabled: boolean; delayMinutes: number; titleEn: string; titleAr: string; bodyEn: string; bodyAr: string;
  imageUrl: string | null; deepLink: string | null; sent: number; opened: number; ordered: number;
};
type Overview = { settings: { dailyPromoLimit: number; quietStartHour: number; quietEndHour: number; paused: boolean }; customersOptedOut: number; rules: Rule[] };

const UNIT: Record<string, 'min' | 'h' | 'd'> = { CART_1: 'min', CART_2: 'h', VOUCHER_ENDING: 'h', FAVOURITE_OFFER: 'h', NEVER_ORDERED: 'd', IDLE: 'd', RATING: 'min' };
const PER = { min: 1, h: 60, d: 1440 };

export default function AutoMessagesPage() {
  const { t } = useLang();
  const { can } = usePermissions();
  const canEdit = can('MANAGE_BROADCASTS');
  const o = useApi<Overview>('/admin/auto-messages');
  const [editing, setEditing] = useState<Rule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const INFO: Record<string, { en: string; ar: string; whenEn: string; whenAr: string; promo: boolean; push: boolean }> = {
    CART_1: { en: 'Cart reminder 1', ar: 'تذكير السلة ١', whenEn: 'after the cart is left untouched for', whenAr: 'بعد ترك السلة دون تغيير لمدة', promo: false, push: true },
    VOUCHER_ENDING: { en: 'Voucher ending', ar: 'قسيمة قاربت على الانتهاء', whenEn: 'when an unused voucher ends within', whenAr: 'عندما تنتهي قسيمة غير مستخدمة خلال', promo: false, push: true },
    CART_2: { en: 'Cart reminder 2', ar: 'تذكير السلة ٢', whenEn: 'after the cart is left untouched for', whenAr: 'بعد ترك السلة دون تغيير لمدة', promo: false, push: true },
    FAVOURITE_OFFER: { en: 'New offer at a favourite store', ar: 'عرض جديد من متجر مفضل', whenEn: 'when a favourite store started an offer within the last', whenAr: 'عندما يبدأ متجر مفضل عرضًا خلال آخر', promo: true, push: true },
    NEVER_ORDERED: { en: 'Never ordered', ar: 'لم يطلب أبدًا', whenEn: 'after signing up without an order for', whenAr: 'بعد التسجيل دون أي طلب لمدة', promo: true, push: true },
    IDLE: { en: 'We miss you', ar: 'وحشتنا', whenEn: 'after no order for', whenAr: 'بعد عدم الطلب لمدة', promo: true, push: true },
    RATING: { en: 'Rating popup (in the app, no push)', ar: 'نافذة التقييم (داخل التطبيق، بدون إشعار)', whenEn: 'the next time the app opens, at least this long after delivery:', whenAr: 'عند فتح التطبيق التالي، بعد التوصيل بمدة لا تقل عن:', promo: false, push: false },
  };
  const unitText = (u: 'min' | 'h' | 'd') => (u === 'min' ? t('minutes', 'دقيقة') : u === 'h' ? t('hours', 'ساعة') : t('days', 'يوم'));
  const timing = (r: Rule) => `${Math.round(r.delayMinutes / PER[UNIT[r.key]])} ${unitText(UNIT[r.key])}`;

  const save = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await o.reload();
    } catch (e) {
      setError(apiErrorMessage(e, t('Not saved.', 'لم يُحفظ.')));
    } finally {
      setBusy(null);
    }
  };
  const patchSettings = (body: Record<string, unknown>) => save('settings', () => apiClient.patch('/admin/auto-messages/settings', body));
  const s = o.data?.settings;
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('Automatic messages', 'الرسائل التلقائية')}
        subtitle={t(
          'Sent by themselves when a customer is due one. Each customer gets each message once. Order updates are never limited.',
          'تُرسل تلقائيًا عندما يستحقها العميل. يستلم العميل كل رسالة مرة واحدة. تحديثات الطلبات لا تتأثر أبدًا.',
        )}
      />
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {o.error && <p role="alert" className="text-sm text-red-700">{o.error}</p>}

      {s && (
        <Card title={t('Rules for all automatic messages', 'قواعد كل الرسائل التلقائية')} testId="auto-settings">
          {/* Owner 2026-12-24: the three settings line up, and "all messages" is the same On/Off switch as each message's. */}
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4">
            <LabeledSelect label={t('Promotional messages a day', 'رسائل ترويجية في اليوم')} value={s.dailyPromoLimit} disabled={!canEdit || busy === 'settings'}
              onChange={(e) => void patchSettings({ dailyPromoLimit: Number(e.target.value) })} data-testid="auto-daily-limit">
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
            </LabeledSelect>
            <LabeledSelect label={t('Quiet hours from (Cairo)', 'ساعات الهدوء من (القاهرة)')} value={s.quietStartHour} disabled={!canEdit || busy === 'settings'}
              onChange={(e) => void patchSettings({ quietStartHour: Number(e.target.value) })} data-testid="auto-quiet-start">
              {hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}
            </LabeledSelect>
            <LabeledSelect label={t('Quiet hours until', 'ساعات الهدوء حتى')} value={s.quietEndHour} disabled={!canEdit || busy === 'settings'}
              onChange={(e) => void patchSettings({ quietEndHour: Number(e.target.value) })} data-testid="auto-quiet-end">
              {hours.map((h) => <option key={h} value={h}>{hh(h)}</option>)}
            </LabeledSelect>
            <div className="flex items-center justify-end gap-2 pb-1">
              <span className="text-sm font-medium text-gray-700">{t('All messages', 'كل الرسائل')}</span>
              <Button size="sm" variant={s.paused ? 'secondary' : 'primary'} disabled={!canEdit} loading={busy === 'settings'} onClick={() => void patchSettings({ paused: !s.paused })} data-testid="auto-pause">
                {s.paused ? t('⏸ Paused', '⏸ متوقفة مؤقتًا') : t('● On', '● يعمل')}
              </Button>
            </div>
          </div>
          <p className="mt-2 text-xs text-gray-500">
            {t(
              'Promotional = new offer, never ordered, we miss you, and broadcasts. Cart reminders and "voucher ending" do not count, but a cart reminder never goes out on a day the customer got a promotional message. If two are due, the one higher in the list wins.',
              'الترويجية = عرض جديد، لم يطلب أبدًا، وحشتنا، والرسائل الجماعية. تذكيرات السلة و«قسيمة قاربت على الانتهاء» لا تُحسب، لكن تذكير السلة لا يُرسل في يوم استلم فيه العميل رسالة ترويجية. إذا استحق العميل رسالتين تفوز الأعلى في القائمة.',
            )}
            {' '}
            {t(`${o.data?.customersOptedOut ?? 0} customers turned "Offers & reminders" off.`, `${o.data?.customersOptedOut ?? 0} عميل أوقفوا «العروض والتذكيرات».`)}
          </p>
          {s.paused && <p className="mt-2"><Badge tone="red">{t('All automatic messages are paused', 'كل الرسائل التلقائية متوقفة مؤقتًا')}</Badge></p>}
        </Card>
      )}

      <Card pad={false} title={t('Messages, most important first', 'الرسائل، الأهم أولًا')}>
        <ul className="divide-y divide-gray-100">
          {(o.data?.rules ?? []).map((r) => {
            const info = INFO[r.key];
            return (
              <li key={r.key} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid={`auto-rule-${r.key}`}>
                {r.imageUrl ? <img src={resolveMediaUrl(r.imageUrl)} alt="" className="h-10 w-10 rounded-lg object-cover" /> : <div className="h-10 w-10 rounded-lg bg-gray-100" />}
                <div className="min-w-[14rem] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t(info?.en ?? r.key, info?.ar ?? r.key)}</span>
                    {info?.promo && <Badge tone="amber">{t('Promotional', 'ترويجية')}</Badge>}
                  </div>
                  <div className="text-xs text-gray-500">{t(info?.whenEn ?? '', info?.whenAr ?? '')} <b>{timing(r)}</b></div>
                  <div className="truncate text-xs text-gray-600"><bdi>{t(r.titleEn, r.titleAr)}</bdi> — <bdi>{t(r.bodyEn, r.bodyAr)}</bdi></div>
                </div>
                <div className="text-xs text-gray-600" title={t('Last 30 days', 'آخر ٣٠ يومًا')}>
                  {info?.push
                    ? t(`${r.sent} sent · ${r.opened} opened · ${r.ordered} ordered within 24 h`, `${r.sent} أُرسلت · ${r.opened} فُتحت · ${r.ordered} طلبوا خلال ٢٤ ساعة`)
                    : t(`${r.sent} shown`, `${r.sent} ظهرت`)}
                </div>
                <div className="flex items-center gap-2">
                  {canEdit && <Button size="sm" onClick={() => setEditing(r)} data-testid={`auto-edit-${r.key}`}>{t('Edit', 'تعديل')}</Button>}
                  <Button size="sm" variant={r.enabled && !s?.paused ? 'primary' : 'secondary'} disabled={!canEdit} loading={busy === r.key}
                    onClick={() => void save(r.key, () => apiClient.patch(`/admin/auto-messages/rules/${r.key}`, { enabled: !r.enabled }))} data-testid={`auto-toggle-${r.key}`}>
                    {r.enabled ? (s?.paused ? t('⏸ On (all paused)', '⏸ يعمل (الكل متوقف)') : t('● On', '● يعمل')) : t('○ Off', '○ متوقف')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      {editing && <RuleEditor rule={editing} push={INFO[editing.key]?.push ?? true} unit={UNIT[editing.key]} unitText={unitText(UNIT[editing.key])}
        title={t(INFO[editing.key]?.en ?? editing.key, INFO[editing.key]?.ar ?? editing.key)} onClose={() => setEditing(null)} onSaved={() => void o.reload()} />}
    </div>
  );
}

function RuleEditor({ rule, push, unit, unitText, title, onClose, onSaved }: { rule: Rule; push: boolean; unit: 'min' | 'h' | 'd'; unitText: string; title: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const [f, setF] = useState({ ...rule, amount: String(Math.round(rule.delayMinutes / PER[unit])) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [phone, setPhone] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const ok = await fn();
      if (ok) setMsg({ ok: true, text: ok });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessage(e, t('Not saved.', 'لم يُحفظ.')) });
    } finally {
      setBusy(false);
    }
  };
  const saveAll = () => run(async () => {
    await apiClient.patch(`/admin/auto-messages/rules/${rule.key}`, {
      delayMinutes: Math.round(Number(f.amount) * PER[unit]), titleEn: f.titleEn, titleAr: f.titleAr, bodyEn: f.bodyEn, bodyAr: f.bodyAr,
      ...(push ? { deepLink: f.deepLink || null } : {}),
    });
    onClose();
  });
  const upload = (picked: File) => run(async () => {
    const form = new FormData();
    form.append('image', picked);
    const res = await apiClient.post(`/admin/auto-messages/rules/${rule.key}/image`, form);
    set('imageUrl', res.data.data.imageUrl);
    return t('Picture saved.', 'تم حفظ الصورة.');
  });
  const removeImage = () => run(async () => {
    await apiClient.patch(`/admin/auto-messages/rules/${rule.key}`, { imageUrl: null });
    set('imageUrl', null);
  });
  const test = () => run(async () => {
    const res = await apiClient.post(`/admin/auto-messages/rules/${rule.key}/test`, { phone });
    const n = res.data.data.phonesRegistered;
    return n > 0 ? t(`Sent to ${n} phone(s) of that account (saved text).`, `أُرسلت إلى ${n} هاتف لهذا الحساب (النص المحفوظ).`) : t('Sent to the app inbox, but that account has no phone registered for notifications.', 'أُرسلت إلى صندوق الرسائل، لكن لا يوجد هاتف مسجل للإشعارات لهذا الحساب.');
  });

  return (
    <Modal open title={title} onClose={onClose} wide footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('Cancel', 'إلغاء')}</Button>
        <Button variant="primary" loading={busy} onClick={() => void saveAll()} data-testid="auto-save">{t('Save', 'حفظ')}</Button>
      </div>
    }>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LabeledInput label={t(`Timing (${unitText})`, `التوقيت (${unitText})`)} type="number" min={1} value={f.amount} onChange={(e) => set('amount', e.target.value)} data-testid="auto-amount" />
        <div className="text-xs text-gray-500 sm:pt-6">{t('Use {store} to put the store name in the text.', 'استخدم {store} لوضع اسم المتجر في النص.')}</div>
        <LabeledInput label={t('Title (English)', 'العنوان (إنجليزي)')} maxLength={60} value={f.titleEn} onChange={(e) => set('titleEn', e.target.value)} />
        <LabeledInput label={t('Title (Arabic)', 'العنوان (عربي)')} maxLength={60} dir="rtl" value={f.titleAr} onChange={(e) => set('titleAr', e.target.value)} />
        <LabeledTextarea label={t('Text (English)', 'النص (إنجليزي)')} maxLength={240} rows={2} value={f.bodyEn} onChange={(e) => set('bodyEn', e.target.value)} />
        <LabeledTextarea label={t('Text (Arabic)', 'النص (عربي)')} maxLength={240} rows={2} dir="rtl" value={f.bodyAr} onChange={(e) => set('bodyAr', e.target.value)} />
        {push && (
          <>
            {rule.key === 'FAVOURITE_OFFER' && !f.deepLink && <p className="text-xs text-gray-500 sm:col-span-2">{t('With no link chosen, it opens the store that has the offer.', 'بدون رابط، تفتح المتجر صاحب العرض.')}</p>}
            <LinkPicker value={f.deepLink ?? ''} onChange={(link) => set('deepLink', link)} />
            <div className="sm:col-span-2">
              <div className="mb-1 text-sm font-medium text-gray-700">{t('Picture in the notification (JPEG, PNG or WebP up to 5 MB — saved as a JPEG every phone shows; wide 2:1 looks best)', 'صورة في الإشعار (JPEG أو PNG أو WebP حتى ٥ ميجابايت — تُحفظ JPEG تظهر على كل الهواتف؛ العريضة ٢:١ أفضل)')}</div>
              <div className="flex flex-wrap items-center gap-2">
                {f.imageUrl && <img src={resolveMediaUrl(f.imageUrl)} alt="" className="h-16 rounded-lg object-cover" />}
                <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const x = e.target.files?.[0]; if (x) void upload(x); e.target.value = ''; }} />
                <Button size="sm" onClick={() => file.current?.click()} loading={busy}>{f.imageUrl ? t('Change picture', 'تغيير الصورة') : t('Add picture', 'إضافة صورة')}</Button>
                {f.imageUrl && <Button size="sm" variant="ghost" onClick={() => void removeImage()}>{t('Remove', 'إزالة')}</Button>}
              </div>
              <p className="mt-1 text-xs text-gray-500">{t('Android shows it now; iPhone from app 1.28.', 'أندرويد يعرضها الآن؛ آيفون من تطبيق 1.28.')}</p>
            </div>
            <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
              <div className="w-56"><LabeledInput label={t('Test: send now to this customer phone', 'تجربة: أرسل الآن لرقم العميل هذا')} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01xxxxxxxxx" data-testid="auto-test-phone" /></div>
              <Button size="sm" disabled={!phone.trim()} loading={busy} onClick={() => void test()} data-testid="auto-test-send">{t('Send test', 'إرسال تجربة')}</Button>
            </div>
          </>
        )}
        {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm sm:col-span-2 ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</p>}
      </div>
    </Modal>
  );
}
