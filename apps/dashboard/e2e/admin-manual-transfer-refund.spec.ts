import { test, expect } from '@playwright/test';
import { SUPER_ADMIN_STORAGE_STATE } from './env';

/**
 * M3a (Launch-Readiness Gap Audit, G-25 / G-12) — Manual Transfer
 * refund. A random-looking (but well-formed) payment id is enough to
 * exercise the confirmation guard and the request wiring itself — the
 * backend's own 404 ("Payment not found") for a nonexistent id is a
 * legitimate, deterministic response to assert against, and never
 * requires seeding a real PAID payment (a multi-step checkout +
 * manual-transfer-approval flow) just to prove the button is wired
 * correctly.
 */
test.describe('Admin Manual Transfer — record refund', () => {
  test.use({ storageState: SUPER_ADMIN_STORAGE_STATE });

  // Owner UAT 2026-11-28 (MT-06): the free "Record a Manual Transfer Refund" form was removed; refunds are handled as request cards.
  test('the Refund requests tab shows the request cards and no manual refund form', async ({ page }) => {
    await page.goto('/manual-transfer');
    await page.getByRole('tab', { name: 'Refund requests' }).click();
    await expect(page.getByTestId('refund-requests')).toBeVisible();
    await expect(page.getByText('Record a Manual Transfer Refund')).toHaveCount(0);
    await expect(page.getByTestId('refund-find')).toHaveCount(0);
  });
});
