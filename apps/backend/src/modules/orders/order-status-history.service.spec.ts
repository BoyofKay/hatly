import { OrderStatusHistoryService } from './order-status-history.service';
import { OrderStatusEvent } from './entities/order-status-event.entity';

describe('OrderStatusHistoryService', () => {
  it('appends one row on the CALLER\'s manager (same transaction), with actor nulls defaulted', async () => {
    const insert = jest.fn(async () => undefined);
    const manager = { getRepository: jest.fn(() => ({ insert })) } as any;
    await new OrderStatusHistoryService().record(manager, { orderId: 'o1', from: null, to: 'PENDING', actorRole: 'CUSTOMER', actorUserId: 'u1' });
    expect(manager.getRepository).toHaveBeenCalledWith(OrderStatusEvent);
    expect(insert).toHaveBeenCalledWith({ orderId: 'o1', fromStatus: null, toStatus: 'PENDING', actorRole: 'CUSTOMER', actorUserId: 'u1' });

    await new OrderStatusHistoryService().record(manager, { orderId: 'o1', from: 'PENDING', to: 'CONFIRMED' });
    expect(insert).toHaveBeenLastCalledWith({ orderId: 'o1', fromStatus: 'PENDING', toStatus: 'CONFIRMED', actorRole: null, actorUserId: null });
  });
});

describe('loadOrderTimeline actor ids (PD-028 A)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadOrderTimeline } = require('./order-status-history.service');
  const repo = { find: async () => [{ toStatus: 'CANCELLED', createdAt: new Date('2026-12-09T10:00:00Z'), actorRole: 'ADMIN', actorUserId: 'staff-1' }] };

  it('the customer view never carries who did it', async () => {
    const [e] = await loadOrderTimeline(repo, 'o1');
    expect(e).toEqual({ status: 'CANCELLED', at: new Date('2026-12-09T10:00:00Z'), actorRole: 'ADMIN' });
  });

  it('the admin view carries the actor id (the name is decided later per viewer)', async () => {
    const [e] = await loadOrderTimeline(repo, 'o1', { withActors: true });
    expect(e.actorUserId).toBe('staff-1');
  });
});
