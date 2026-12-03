import { ConfigService } from '@nestjs/config';
import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { Role } from '../../../common/enums/role.enum';
import { UsersService } from '../../users/users.service';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy account blocking', () => {
  const request = { originalUrl: '/api/v1/orders' } as Request;
  const findById = jest.fn();
  const strategy = new JwtStrategy(
    { get: () => 'test-only-secret' } as unknown as ConfigService,
    { findById } as unknown as UsersService,
  );

  beforeEach(() => jest.resetAllMocks());

  it.each(Object.values(Role))('rejects an unexpired token for a blocked %s', async (role) => {
    findById.mockResolvedValue({ isActive: false });
    await expect(strategy.validate(request, { sub: 'u', role, phone: '01000000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(findById).toHaveBeenCalledWith('u');
  });

  it('rejects a deleted user rather than accepting the old token', async () => {
    findById.mockResolvedValue(null);
    await expect(strategy.validate(request, { sub: 'u', role: Role.CUSTOMER, phone: '01000000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not revive pre-block access tokens when the account is unblocked', async () => {
    const payload = { sub: 'u', role: Role.CUSTOMER, phone: '01000000000' };
    findById.mockResolvedValue({ isActive: true, sessionVersion: 1 });
    await expect(strategy.validate(request, payload)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy.validate(request, { ...payload, sv: 0 })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy.validate(request, { ...payload, sv: 1 })).resolves.toMatchObject({ id: 'u' });
  });

  it('continues to allow an active customer and preserves forced password change', async () => {
    const payload = { sub: 'u', role: Role.CUSTOMER, phone: '01000000000' };
    findById.mockResolvedValue({ isActive: true, mustChangePassword: true });
    await expect(strategy.validate(request, payload)).resolves.toEqual({ id: 'u', role: Role.CUSTOMER, phone: payload.phone });
    await expect(strategy.validate(request, { ...payload, pwc: true })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(strategy.validate({ originalUrl: '/api/v1/auth/session' } as Request, { ...payload, pwc: true })).resolves.toMatchObject({ id: 'u' });
  });
});
