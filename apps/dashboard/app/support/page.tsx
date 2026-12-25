import type { Metadata } from 'next';
import { API_BASE_URL } from '../../lib/api/client';
import { PRIVACY_CONTACT_EMAIL } from '../../lib/legal/public-site';

/**
 * PUBLIC support page (owner 2026-12-25; the App Store "Support URL"). Server-rendered, no sign-in. Arabic first (RTL), English below (LTR).
 * The WhatsApp number is the one set in Admin → Settings (the same one the customer app's "Contact Hatly" opens), read from the public
 * `GET /support/public-contact` and refreshed every 5 minutes; the e-mail is the owner-approved contact of the privacy page. Nothing is
 * invented: without a number the page points to "Contact Hatly" in the app.
 */
export const metadata: Metadata = {
  title: 'دعم Hatly — Hatly Support',
  description: 'How to contact Hatly support about an order, your account or the app.',
};

export const revalidate = 300;

async function supportWhatsapp(): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE_URL}/support/public-contact`, { next: { revalidate: 300 } });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { whatsappNumber?: unknown } };
    const n = body.data?.whatsappNumber;
    // Only the digits count (the setting may be typed with the "+" at either end or with spaces), shown in international form.
    const digits = typeof n === 'string' ? n.replace(/[^0-9]/g, '') : '';
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  } catch {
    return null;
  }
}

const T = {
  ar: {
    title: 'دعم Hatly',
    intro: 'نحن هنا لمساعدتك في طلباتك وحسابك والتطبيق.',
    contactTitle: 'تواصل معنا',
    whatsapp: 'واتساب',
    email: 'البريد الإلكتروني',
    inApp: 'من داخل التطبيق: الملف الشخصي ← «تواصل مع Hatly»، أو افتح الطلب واضغط «تواصل مع Hatly بخصوص الطلب».',
    noNumber: 'رقم واتساب الدعم غير متاح الآن؛ استخدم «تواصل مع Hatly» داخل التطبيق.',
    orderTitle: 'مشكلة في طلب',
    order: [
      'افتح الطلب في التطبيق واضغط «تواصل مع Hatly بخصوص الطلب»، أو راسلنا واذكر رقم الطلب.',
      'اشرح المشكلة (صنف ناقص أو خطأ، تأخير، مشكلة في الدفع) وأرسل صورة إن أمكن.',
      'يراجع فريق Hatly الطلب ويرد عليك ويخبرك بما سيتم بخصوصه.',
    ],
    accountTitle: 'الحساب والخصوصية',
    privacy: 'سياسة الخصوصية',
    deletion: 'حذف الحساب',
  },
  en: {
    title: 'Hatly Support',
    intro: 'We are here to help with your orders, your account and the app.',
    contactTitle: 'Contact us',
    whatsapp: 'WhatsApp',
    email: 'Email',
    inApp: 'In the app: Profile → "Contact Hatly", or open an order and tap "Contact Hatly about this order".',
    noNumber: 'The support WhatsApp number is not available right now; use "Contact Hatly" in the app.',
    orderTitle: 'A problem with an order',
    order: [
      'Open the order in the app and tap "Contact Hatly about this order", or message us with your order number.',
      'Tell us what went wrong (a missing or wrong item, a delay, a payment problem) and send a photo if you can.',
      'The Hatly team reviews the order, replies to you and tells you what will be done about it.',
    ],
    accountTitle: 'Account and privacy',
    privacy: 'Privacy policy',
    deletion: 'Delete your account',
  },
};

function Body({ lang, whatsapp }: { lang: 'ar' | 'en'; whatsapp: string | null }) {
  const t = T[lang];
  const digits = whatsapp?.replace(/[^0-9]/g, '') ?? '';
  return (
    <article dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang} className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm" data-testid={`support-${lang}`}>
      <h2 className="text-xl font-bold text-gray-900">{t.title}</h2>
      <p className="mt-2 text-sm leading-7 text-gray-700">{t.intro}</p>
      <section className="mt-5">
        <h3 className="font-semibold text-gray-900">{t.contactTitle}</h3>
        <ul className="mt-2 space-y-2 text-sm text-gray-700">
          <li>
            {t.whatsapp}:{' '}
            {whatsapp ? (
              <a className="text-hatly-orange underline" href={`https://wa.me/${digits}`} dir="ltr" data-testid={`support-whatsapp-${lang}`}>{whatsapp}</a>
            ) : (
              <span>{t.noNumber}</span>
            )}
          </li>
          {PRIVACY_CONTACT_EMAIL && (
            <li>
              {t.email}:{' '}
              <a className="text-hatly-orange underline" href={`mailto:${PRIVACY_CONTACT_EMAIL}`} dir="ltr">{PRIVACY_CONTACT_EMAIL}</a>
            </li>
          )}
          <li>{t.inApp}</li>
        </ul>
      </section>
      <section className="mt-5">
        <h3 className="font-semibold text-gray-900">{t.orderTitle}</h3>
        <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm leading-7 text-gray-700">
          {t.order.map((x) => <li key={x}>{x}</li>)}
        </ol>
      </section>
      <section className="mt-5">
        <h3 className="font-semibold text-gray-900">{t.accountTitle}</h3>
        <p className="mt-2 flex gap-4 text-sm">
          <a className="text-hatly-orange underline" href="/privacy">{t.privacy}</a>
          <a className="text-hatly-orange underline" href="/account-deletion">{t.deletion}</a>
        </p>
      </section>
    </article>
  );
}

export default async function SupportPage() {
  const whatsapp = await supportWhatsapp();
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <nav className="flex gap-4 text-sm" aria-label="Language">
          <a href="#support-ar" className="text-hatly-orange underline">العربية</a>
          <a href="#support-en" className="text-hatly-orange underline">English</a>
        </nav>
        <div id="support-ar"><Body lang="ar" whatsapp={whatsapp} /></div>
        <div id="support-en"><Body lang="en" whatsapp={whatsapp} /></div>
      </div>
    </main>
  );
}
