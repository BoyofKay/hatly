import { createHash } from 'crypto';

/**
 * F-17 (owner 2026-12-10): what a customer must accept before placing a Wasaly ("وصّلي لمكان") request. The customer app shows these
 * groups (fetched from the server, so the wording can be corrected without an app release) with one checkbox each; every group must be
 * ticked. The value (1,000 EGP) and weight (50 kg) limits are text only (owner: no form fields).
 *
 * Changing ANY wording = a new `version` (keep the old version's text in git history; each consent row stores the exact text it accepted).
 * The wording should be reviewed by a lawyer before Production.
 */
export interface WasalyConsentGroup {
  code: string;
  titleEn: string;
  titleAr: string;
  textEn: string;
  textAr: string;
}

export interface WasalyConsentText {
  version: string;
  introEn: string;
  introAr: string;
  groups: WasalyConsentGroup[];
}

export const WASALY_CONSENT: WasalyConsentText = {
  version: 'wasaly-consent-v1',
  introEn: 'Before we send your item, please confirm each of the following. We cannot carry anything that breaks these rules.',
  introAr: 'قبل ما نوصّل حاجتك، أكّد كل نقطة من دول. مش هنقدر ننقل أي حاجة مخالفة للقواعد دي.',
  groups: [
    {
      code: 'MONEY_VALUABLES',
      titleEn: 'Money and valuables',
      titleAr: 'الفلوس والأشياء الثمينة',
      textEn: 'My item contains no cash or bank cards, and its value is not more than 1,000 EGP.',
      textAr: 'الحاجة مفيهاش فلوس كاش ولا كروت بنكية، وقيمتها مش أكتر من 1,000 جنيه.',
    },
    {
      code: 'DANGEROUS_ILLEGAL',
      titleEn: 'Dangerous, illegal or not allowed',
      titleAr: 'خطر أو مخالف للقانون أو ممنوع',
      textEn:
        'My item contains no weapons, alcohol or drugs, no controlled (scheduled) medicines, nothing illegal, nothing that carries legal liability, and nothing forbidden for religious reasons.',
      textAr:
        'الحاجة مفيهاش أسلحة، ولا كحوليات أو مخدرات، ولا أدوية جدول (مخدرة أو خاضعة للرقابة)، ولا أي حاجة مخالفة للقانون أو عليها مسؤولية قانونية، ولا حاجة ممنوعة لأسباب دينية.',
    },
    {
      code: 'PEOPLE_ANIMALS',
      titleEn: 'People and animals',
      titleAr: 'أشخاص وحيوانات',
      textEn: 'This request is not to transport a person, a child or a live animal.',
      textAr: 'الطلب ده مش لنقل شخص أو طفل أو حيوان حي.',
    },
    {
      code: 'OTHERS_DOCUMENTS',
      titleEn: "Other people's documents",
      titleAr: 'مستندات تخص حد تاني',
      textEn: 'My item contains no official documents that belong to another person.',
      textAr: 'الحاجة مفيهاش مستندات رسمية تخص شخص تاني.',
    },
    {
      code: 'FRAGILE_LEAKING_COOLING',
      titleEn: 'Fragile, leaking or needs cooling',
      titleAr: 'قابل للكسر أو بيسرّب أو محتاج تبريد',
      textEn: 'My item is not glass, pottery or anything else that breaks, does not leak, and does not need to be kept cold.',
      textAr: 'الحاجة مش إزاز ولا فخار ولا أي حاجة بتتكسر، ومش بتسرّب، ومش محتاجة تلاجة.',
    },
    {
      code: 'SIZE_WEIGHT',
      titleEn: 'Size and weight',
      titleAr: 'الحجم والوزن',
      textEn: 'My item weighs no more than 50 kg and fits in the Hatly delivery box.',
      textAr: 'وزن الحاجة مش أكتر من 50 كيلو، وبتدخل في صندوق توصيل هاتلي.',
    },
    {
      code: 'UNKNOWN_CONTENTS',
      titleEn: 'Known contents',
      titleAr: 'محتوى معروف',
      textEn: 'I know what my item contains, and the driver may look at it and photograph it when picking it up.',
      textAr: 'أنا عارف الحاجة فيها إيه، ومن حق المندوب يشوفها ويصوّرها وقت الاستلام.',
    },
    {
      code: 'RESPONSIBILITY',
      titleEn: 'Responsibility',
      titleAr: 'المسؤولية',
      textEn:
        'I confirm that I own this item or have the right to send it, that it follows every rule above, and that I described it truthfully. I am fully responsible for the item and what is inside it. Hatly carries the item as it was handed over and does not open or check closed packaging. Hatly is not responsible for the contents, or for damage caused by poor packaging or by breaking these rules. Hatly may refuse, stop or return any item that breaks these rules, and may report a forbidden item to the authorities.',
      textAr:
        'بأكّد إن الحاجة دي بتاعتي أو من حقي أبعتها، وإنها ملتزمة بكل القواعد اللي فوق، وإني وصفتها صح. أنا المسؤول بالكامل عن الحاجة واللي جوّاها. هاتلي بيوصّل الحاجة زي ما استلمها، ومش بيفتح أو يفحص التغليف المقفول. هاتلي مش مسؤول عن محتوى الحاجة، ولا عن أي تلف سببه التغليف أو مخالفة القواعد دي. ومن حق هاتلي يرفض أو يوقف أو يرجّع أي حاجة مخالفة، ويبلّغ الجهات المختصة لو الحاجة ممنوعة.',
    },
  ],
};

/** A stable hash of the exact text (key order fixed by the literal above). */
export const WASALY_CONSENT_SHA256 = createHash('sha256').update(JSON.stringify(WASALY_CONSENT)).digest('hex');
export const WASALY_CONSENT_CODES = WASALY_CONSENT.groups.map((g) => g.code);
