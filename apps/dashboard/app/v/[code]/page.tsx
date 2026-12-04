import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Hatly voucher · قسيمة هاتلي' };

/**
 * Opened by scanning a voucher QR (owner decision 2026-12-04). With the Hatly app installed, Android opens the app straight on the voucher
 * (app link); otherwise this page shows the code and how to use it. Public: it shows only the code that was printed on the card.
 */
export default async function VoucherLanding({ params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = decodeURIComponent(raw).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 bg-gradient-to-b from-orange-50 to-white px-6 py-10 text-center">
      <p className="text-2xl font-bold text-hatly-orange">Hatly · هاتلي</p>
      <p dir="rtl" className="text-lg font-semibold text-gray-900">لديك قسيمة خصم!</p>
      <p className="text-gray-700">You have a voucher!</p>
      <p dir="ltr" className="rounded-xl border-2 border-dashed border-hatly-orange bg-white px-5 py-3 font-mono text-2xl font-bold tracking-wider">{code}</p>
      <ol dir="rtl" className="list-decimal space-y-1 ps-5 text-start text-sm text-gray-700">
        <li>نزّل تطبيق هاتلي وسجّل حسابك.</li>
        <li>افتح «قسائمي» من صفحة حسابي واكتب الكود أعلاه — أو امسح رمز QR مرة أخرى بعد التسجيل.</li>
        <li>تظهر القسيمة عند إتمام الطلب.</li>
      </ol>
      <ol className="list-decimal space-y-1 ps-5 text-start text-sm text-gray-700">
        <li>Install the Hatly app and sign up.</li>
        <li>Open “My vouchers” in your account and type the code above — or scan the QR again after signing up.</li>
        <li>The voucher shows at checkout.</li>
      </ol>
      <a href="https://play.google.com/store/apps/details?id=dev.hatly.customer" className="rounded-xl bg-hatly-orange px-5 py-3 font-semibold text-white">Get Hatly on Google Play · حمّل التطبيق</a>
    </main>
  );
}
