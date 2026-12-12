'use client';
import { minorToEgpInput, parseEgpToMinorAllowZero } from '../../../lib/money';

import { useEffect, useRef, useState } from 'react';
import { clearBusinessConfigValue, getBusinessConfigValue, setBusinessConfigValue } from '../../../lib/api/admin-business-config';
import {
  EMPTY_ROUTE_DEFAULT_FORM,
  ROUTE_DEFAULT_DEFS,
  buildRouteDefault,
  formFromValue,
  statusOf,
  type RouteDefaultDef,
  type RouteDefaultForm,
  type RouteDefaultStatus,
} from '../../../lib/service-routes/route-defaults';
import { apiErrorMessage } from '../../../lib/api/errors';
import { useLang } from '../../../lib/ui/lang';
import { WALLET_CODES, walletWords } from '../../../components/orders/PaymentPill';

const CUSTOMER_OTP_ENABLED_KEY = 'CUSTOMER_OTP_ENABLED';

/**
 * M3a (Launch-Readiness Gap Audit, G-28). A curated, understood subset
 * of `BusinessConfigKey` (business-config-key.enum.ts) — NOT every key
 * the backend's generic `PUT admin/business-config/:key` would accept.
 * Deliberately excluded (documented in the M3a report, not silently
 * dropped): the Hatly / Wasally default route locations (lat/lng/label objects — they have
 * their own card, `RouteDefaultsCard`, below; PD-012) and
 * `CHECKOUT_ENABLED_ELECTRONIC_METHODS` (an array of a payment-method
 * enum needing a multi-select, not a single scalar control) — both real
 * capabilities, just outside this generic editor's single-scalar shape.
 * `CUSTOMER_OTP_ENABLED` is already its own dedicated control above,
 * not duplicated here.
 */
/** `money`: stored as integer piastres, shown and typed as EGP with up to 2 decimals (10.50). */
/** `km`: stored as whole metres (steps of 100), shown and typed as km with up to 1 decimal (3 or 2.5). */
type ConfigFieldType = 'boolean' | 'integer' | 'decimal' | 'enum' | 'string' | 'money' | 'km';

interface ConfigFieldDef {
  key: string;
  label: string;
  labelAr: string;
  type: ConfigFieldType;
  options?: string[];
  unit?: string;
  unitAr?: string;
  help: string;
  helpAr: string;
  /** The setting may be cleared (its absence has a defined meaning, e.g. a default or "off"). */
  clearable?: boolean;
  /** A boolean with only ON and OFF (no "Unset"): a value never saved is shown as this default. Owner 2026-12-10. */
  booleanDefault?: boolean;
}

const CONFIG_FIELDS: ConfigFieldDef[] = [
  // PD-034 (owner decisions 2026-12-11): one switch per SMS-code flow (Google Firebase), all OFF until turned on here.
  {
    "key": "SMS_CUSTOMER_SIGNUP_ENABLED",
    "label": "SMS code: customer sign-up and \"Verify your phone number\"",
    "labelAr": "رمز SMS: تسجيل العملاء و«تحقق من رقم هاتفك»",
    "type": "boolean",
    "help": "On: new customers confirm their number with an SMS code sent by Google Firebase, and existing customers can verify from the app (the welcome voucher is given when a promotion is on). Off: sign-up works as before. About $0.14 per SMS.",
    "helpAr": "عند التشغيل يؤكد العملاء الجدد رقمهم برمز SMS ترسله Google Firebase، ويمكن للعملاء الحاليين التحقق من التطبيق (وتُمنح قسيمة الترحيب عند وجود عرض فعّال). عند الإيقاف يعمل التسجيل كما كان. التكلفة نحو 0.14 دولار لكل رسالة.",
    "booleanDefault": false
  },
  {
    "key": "SMS_CUSTOMER_RESET_ENABLED",
    "label": "SMS code: customer \"Forgot password?\"",
    "labelAr": "رمز SMS: «نسيت كلمة المرور» للعملاء",
    "type": "boolean",
    "help": "On: customers reset their password with an SMS code (5 a day per number, then the request form). Off: the request form only.",
    "helpAr": "عند التشغيل يعيد العملاء تعيين كلمة المرور برمز SMS (5 مرات يوميًا لكل رقم ثم نموذج الطلب). عند الإيقاف نموذج الطلب فقط.",
    "booleanDefault": false
  },
  {
    "key": "SMS_DRIVER_RESET_ENABLED",
    "label": "SMS code: driver \"Forgot password?\"",
    "labelAr": "رمز SMS: «نسيت كلمة المرور» للمندوبين",
    "type": "boolean",
    "help": "On: drivers reset their password with an SMS code. Off: the request form only.",
    "helpAr": "عند التشغيل يعيد المندوبون تعيين كلمة المرور برمز SMS. عند الإيقاف نموذج الطلب فقط.",
    "booleanDefault": false
  },
  {
    "key": "SMS_STORE_STAFF_RESET_ENABLED",
    "label": "SMS code: store staff \"Forgot password?\"",
    "labelAr": "رمز SMS: «نسيت كلمة المرور» لموظفي المتاجر",
    "type": "boolean",
    "help": "On: store staff reset their panel password with an SMS code. Off: the request form only.",
    "helpAr": "عند التشغيل يعيد موظفو المتاجر تعيين كلمة مرور اللوحة برمز SMS. عند الإيقاف نموذج الطلب فقط.",
    "booleanDefault": false
  },
  {
    "key": "SMS_OPS_STAFF_RESET_ENABLED",
    "label": "SMS code: Ops team \"Forgot password?\"",
    "labelAr": "رمز SMS: «نسيت كلمة المرور» لفريق التشغيل",
    "type": "boolean",
    "help": "On: the Ops team and Ops supervisors reset their password with an SMS code AND their authenticator code. Admins and the Super Admin always use the request form. Off: the request form only.",
    "helpAr": "عند التشغيل يعيد فريق التشغيل ومشرفوه تعيين كلمة المرور برمز SMS مع رمز تطبيق المصادقة. المسؤولون والمسؤول الأعلى يستخدمون نموذج الطلب دائمًا. عند الإيقاف نموذج الطلب فقط.",
    "booleanDefault": false
  },
  {
    "key": "AUTOMATIC_DISPATCH_ENABLED",
    "label": "Automatic dispatch",
    "labelAr": "التوزيع التلقائي للطلبات",
    "type": "boolean",
    "help": "On: eligible orders are assigned automatically. Off: Operations assigns them manually from Dispatch. Unset defaults to On.",
    "helpAr": "عند التفعيل تُسند الطلبات المؤهلة تلقائيًا. عند الإيقاف يتولى فريق العمليات إسنادها يدويًا من صفحة التوزيع. الإعداد الافتراضي عند عدم التحديد: مفعّل."
  },
  {
    "key": "MULTI_VENDOR_ORDERS_ENABLED",
    "label": "Multi-vendor orders",
    "labelAr": "الطلبات متعددة المتاجر",
    "type": "boolean",
    "help": "On: checkout accepts up to three vendor groups. Off: checkout rejects carts with more than one group without deleting cart contents. Unset defaults to On.",
    "helpAr": "عند التفعيل يُسمح بإتمام طلب يضم حتى ثلاث مجموعات متاجر. عند الإيقاف يُرفض إتمام طلب يضم أكثر من مجموعة دون حذف محتويات السلة. الافتراضي عند عدم التحديد: مفعّل."
  },
  {
    "key": "VENDOR_SETTLEMENT_FREQUENCY",
    "label": "Default vendor settlement frequency",
    "labelAr": "دورة تسوية المتاجر الافتراضية",
    "type": "enum",
    "options": [
      "WEEKLY",
      "MONTHLY"
    ],
    "help": "Weekly or monthly fallback for vendors without their own contractual frequency. Vendor-specific terms override it for all branches. New closings record the effective frequency; no automatic closing or change to closed periods. Required if no vendor override exists.",
    "helpAr": "الدورة الأسبوعية أو الشهرية الافتراضية للمتاجر التي لا تملك دورة تعاقدية خاصة. شروط المتجر الخاصة لها الأولوية لجميع فروعه. يُسجَّل الإعداد الفعلي عند التقفيل الجديد، دون تقفيل تلقائي أو تعديل الفترات المغلقة. يلزم تحديده إذا لم توجد شروط خاصة."
  },
  {
    "key": "DRIVER_SETTLEMENT_FREQUENCY",
    "label": "Driver settlement frequency (legacy)",
    "labelAr": "دورة تسوية المندوبين (إعداد سابق)",
    "type": "enum",
    "options": [
      "WEEKLY",
      "MONTHLY"
    ],
    "help": "Weekly/monthly legacy setting. Current courier closings are recorded as daily financial closings, independent of starting or ending a shift. This setting does not schedule or control current closings.",
    "helpAr": "إعداد سابق أسبوعي أو شهري. تُسجَّل التقفيلات المالية الحالية للمندوبين كتقفيلات يومية مستقلة عن بدء الوردية أو إنهائها. لا يتحكم هذا الإعداد في توقيت التقفيلات الحالية."
  },
  {
    "key": "REGISTERED_VENDOR_PRICE_PER_100M_MINOR",
    "label": "Delivery price per 100 m",
    "labelAr": "سعر التوصيل لكل 100 متر",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Required. The price of every 100 m of the delivery route, from the store to the customer (step 1 of the formula above). Used for store orders and for Hatly / Wasally. Example: 1.00 = 10 EGP per km. Beyond the \"Full rate up to\" distance, the long-distance price is used instead, when set.",
    "helpAr": "إلزامي. سعر كل 100 متر من مسار التوصيل من المتجر إلى العميل (الخطوة 1 في المعادلة بالأعلى). يُستخدم لطلبات المتاجر ولهاتلي ووصّلي. مثال: 1.00 = 10 ج.م لكل كم. بعد مسافة «السعر الكامل حتى» يُستخدم سعر المسافات الطويلة بدلًا منه إذا تم تحديده."
  },
  {
    "key": "REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR",
    "label": "Minimum distance-based delivery fee",
    "labelAr": "الحد الأدنى لرسوم التوصيل حسب المسافة",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Required. The lowest distance fee: when the distance fee is less, this amount is charged (step 2). Example: 15.00 means short trips cost 15 EGP. The fixed \"fee for this area\" of a village is not raised to it.",
    "helpAr": "إلزامي. أقل رسوم توصيل حسب المسافة: إذا كانت رسوم المسافة أقل، يُحسب هذا المبلغ (الخطوة 2). مثال: 15.00 يعني أن المشاوير القصيرة بـ 15 ج.م. لا تُرفع «رسوم المنطقة» الثابتة للقرية إلى هذا الحد."
  },
  {
    "key": "REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS",
    "label": "Full rate up to",
    "labelAr": "السعر الكامل حتى",
    "type": "km",
    "unit": "km",
    "unitAr": "كم",
    "help": "The distance charged at the full price per 100 m; beyond it the long-distance price applies (step 1). Blank = 3 km. Steps of 0.1 km, from 0.1 to 100 km. Has no effect while the long-distance price is blank.",
    "helpAr": "المسافة التي تُحسب بالسعر الكامل لكل 100 متر؛ بعدها يُطبَّق سعر المسافات الطويلة (الخطوة 1). الفارغ = 3 كم. بخطوات 0.1 كم من 0.1 إلى 100 كم. ليس له تأثير طالما سعر المسافات الطويلة فارغ.",
    "clearable": true
  },
  {
    "key": "REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR",
    "label": "Long-distance price per 100 m",
    "labelAr": "سعر المسافات الطويلة لكل 100 متر",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "The price of every 100 m beyond the \"Full rate up to\" distance (step 1), so far villages are not too expensive. Example: 0.40 = 4 EGP per km; a 15.6 km trip = 3 km × 10 + 12.6 km × 4 = 80.40 EGP. Must be more than 0. Blank = the full price for the whole distance.",
    "helpAr": "سعر كل 100 متر بعد مسافة «السعر الكامل حتى» (الخطوة 1) حتى لا تكون القرى البعيدة مكلفة جدًا. مثال: 0.40 = 4 ج.م لكل كم؛ مشوار 15.6 كم = 3 كم × 10 + 12.6 كم × 4 = 80.40 ج.م. يجب أن يكون أكبر من 0. الفارغ = السعر الكامل لكل المسافة.",
    "clearable": true
  },
  {
    "key": "REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR",
    "label": "Maximum distance-based delivery fee",
    "labelAr": "الحد الأقصى لرسوم التوصيل حسب المسافة",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "The highest distance fee: when the distance fee is more, this amount is charged (step 3). The far-store surcharge, extra-store fee and Hatly / Wasally multiplier are still added. It cannot be lower than the minimum fee. Blank = no maximum (the real calculation applies).",
    "helpAr": "أعلى رسوم توصيل حسب المسافة: إذا كانت رسوم المسافة أكثر، يُحسب هذا المبلغ (الخطوة 3). تُضاف بعده رسوم المتجر البعيد ورسوم المتجر الإضافي ومعامل هاتلي ووصّلي. لا يمكن أن يكون أقل من الحد الأدنى. الفارغ = بدون حد أقصى (يُطبَّق الحساب الفعلي).",
    "clearable": true
  },
  {
    "key": "REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR",
    "label": "Additional vendor delivery fee",
    "labelAr": "رسوم التوصيل لكل متجر إضافي",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Required. Added once for each extra store in the same order, after the first (step 5). Example: 5.00 with 3 stores adds 10 EGP. 0 = no extra charge. Cancelling a store removes its extra fee.",
    "helpAr": "إلزامي. يُضاف مرة لكل متجر إضافي في نفس الطلب بعد الأول (الخطوة 5). مثال: 5.00 مع 3 متاجر يضيف 10 ج.م. الصفر = بدون رسوم إضافية. إلغاء متجر يحذف رسومه الإضافية."
  },
  {
    "key": "ADDRESS_CHECK_TOWN_FAR_METERS",
    "label": "Address check — town: ask when the pin is farther than",
    "labelAr": "فحص العنوان — المدينة: اسأل إذا كان الدبوس أبعد من",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Town zones: the app asks \"Switch or keep?\" when the customer's map pin is farther than this from the centre of the neighborhood they chose, AND another neighborhood's centre is nearer by at least the town margin below. Blank = 300 m; allowed 0–20000 m.",
    "helpAr": "مناطق المدينة: يسأل التطبيق «غيّر ولا سيبهم؟» إذا كان دبوس العميل أبعد من هذه المسافة عن منتصف الحي الذي اختاره، وكان منتصف حي آخر أقرب بمقدار هامش المدينة بالأسفل على الأقل. الافتراضي 300 متر؛ المسموح من 0 إلى 20000 متر.",
    "clearable": true
  },
  {
    "key": "ADDRESS_CHECK_TOWN_MARGIN_METERS",
    "label": "Address check — town: another neighborhood nearer by at least",
    "labelAr": "فحص العنوان — المدينة: حي آخر أقرب بمقدار",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Town zones: how much nearer another neighborhood's centre must be before the app suggests switching. Blank = 100 m.",
    "helpAr": "مناطق المدينة: كم يجب أن يكون منتصف حي آخر أقرب قبل أن يقترح التطبيق التغيير. الافتراضي 100 متر.",
    "clearable": true
  },
  {
    "key": "ADDRESS_CHECK_VILLAGE_FAR_METERS",
    "label": "Address check — village: ask when the pin is farther than",
    "labelAr": "فحص العنوان — القرية: اسأل إذا كان الدبوس أبعد من",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Village zones: the app asks \"Switch or keep?\" when the pin is farther than this from the chosen village's centre AND another centre is nearer by at least the village margin below. Blank = 700 m.",
    "helpAr": "مناطق القرى: يسأل التطبيق «غيّر ولا سيبهم؟» إذا كان الدبوس أبعد من هذه المسافة عن منتصف القرية المختارة وكان منتصف آخر أقرب بمقدار هامش القرية بالأسفل على الأقل. الافتراضي 700 متر.",
    "clearable": true
  },
  {
    "key": "ADDRESS_CHECK_VILLAGE_MARGIN_METERS",
    "label": "Address check — village: another village nearer by at least",
    "labelAr": "فحص العنوان — القرية: قرية أخرى أقرب بمقدار",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Village zones: how much nearer another centre must be before the app suggests switching. Blank = 300 m.",
    "helpAr": "مناطق القرى: كم يجب أن يكون منتصف آخر أقرب قبل أن يقترح التطبيق التغيير. الافتراضي 300 متر.",
    "clearable": true
  },
  {
    "key": "ADDRESS_CHECK_VILLAGE_ALWAYS_METERS",
    "label": "Address check — village: always ask beyond",
    "labelAr": "فحص العنوان — القرية: اسأل دائمًا لو الدبوس أبعد من",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Village zones: the app always asks when the pin is farther than this from the chosen village's centre, even if no other village is nearer. Blank = 1500 m.",
    "helpAr": "مناطق القرى: يسأل التطبيق دائمًا إذا كان الدبوس أبعد من هذه المسافة عن منتصف القرية المختارة، حتى لو لم تكن هناك قرية أقرب. الافتراضي 1500 متر.",
    "clearable": true
  },
  {
    "key": "PRICE_CONFIRMATION_WINDOW_MINUTES",
    "label": "Time for the customer to accept a price",
    "labelAr": "مهلة موافقة العميل على السعر",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "For a Hatly request or a store's custom request, Operations enter the price and the customer must accept it within this time, or the order is cancelled. Blank = 10 minutes; allowed 2–120. Used only when \"Customer must accept the price\" is On.",
    "helpAr": "في طلب هاتلي أو الطلب المخصص من متجر، يُدخل فريق العمليات السعر ويجب أن يوافق العميل عليه خلال هذه المدة، وإلا يُلغى الطلب. الافتراضي 10 دقائق؛ المسموح 2–120. يُستخدم فقط عند تفعيل «يجب أن يوافق العميل على السعر».",
    "clearable": true
  },
  {
    "key": "PRICE_CONFIRMATION_REQUIRED",
    "label": "Customer must accept the price",
    "labelAr": "يجب أن يوافق العميل على السعر",
    "type": "boolean",
    "help": "Applies to a Hatly request or a store's custom request once Operations enter the price. On: the order waits until the customer accepts it in time (above), or it is cancelled. Off: the order carries on; the customer is told the price and may acknowledge it (optional, no time limit). Applies to orders placed after the change. Unset defaults to On.",
    "helpAr": "في طلب هاتلي أو الطلب المخصص من متجر، بعد أن يُدخل فريق العمليات السعر. عند التفعيل: ينتظر الطلب موافقة العميل في المهلة أعلاه وإلا يُلغى. عند الإيقاف: يستمر الطلب، ويُبلَّغ العميل بالسعر ويمكنه تأكيد اطّلاعه عليه (اختياري وبدون مهلة). يسري على الطلبات الجديدة بعد التغيير. الإعداد الافتراضي عند عدم التحديد: مفعّل.",
    "booleanDefault": true,
    "clearable": true
  },
  {
    "key": "VOICE_NOTE_MAX_SECONDS",
    "label": "Voice note limit",
    "labelAr": "الحد الأقصى للرسالة الصوتية",
    "type": "integer",
    "unit": "seconds",
    "unitAr": "ثانية",
    "help": "The longest voice note a customer can record on a Hatly, Wasaly or store custom request. Blank = 300 seconds (5 minutes); allowed 30–600 seconds. Applies to new recordings.",
    "helpAr": "أطول رسالة صوتية يستطيع العميل تسجيلها في طلب هاتلي أو وصّلي أو الطلب المخصص من متجر. الافتراضي 300 ثانية (5 دقائق)؛ المسموح 30–600 ثانية. يسري على التسجيلات الجديدة.",
    "clearable": true
  },
  {
    "key": "HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER",
    "label": "Hatly & Wasally delivery fee multiplier",
    "labelAr": "معامل رسوم توصيل هاتلي ووصّلي",
    "type": "decimal",
    "unit": "× base fee",
    "unitAr": "× الرسم الأساسي",
    "help": "Required. Hatly and Wasally requests pay the delivery fee (distance fee + far-store surcharge) times this number (step 6). Example: 1.5 turns a 20 EGP fee into 30 EGP. Positive, up to 10. New quotes only; orders already placed keep their fee.",
    "helpAr": "إلزامي. طلبات هاتلي ووصّلي تدفع رسوم التوصيل (رسوم المسافة + رسوم المتجر البعيد) مضروبة في هذا الرقم (الخطوة 6). مثال: 1.5 يجعل رسوم 20 ج.م تصبح 30 ج.م. رقم موجب حتى 10. يسري على الأسعار الجديدة فقط؛ الطلبات القائمة تحتفظ برسومها."
  },
  {
    "key": "DRIVER_CASH_WARNING_MINOR",
    "label": "Driver cash exposure warning",
    "labelAr": "حد التنبيه للنقدية المستحقة على المندوب",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Alerts Operations when the driver's net balance owed to Hatly reaches this amount: on his delivered orders not yet settled, the cash he collected minus what he paid the stores and minus what Hatly owes him (his earnings, goods he paid for prepaid orders), plus settled amounts he has not paid yet. A driver whose balance is in his favour counts as zero. The order value itself is not counted. Must not exceed the maximum.",
    "helpAr": "يُرسل تنبيهًا للعمليات عندما يصل صافي المستحق على المندوب لهاتلي إلى هذا المبلغ: على طلباته المسلّمة التي لم تُقفل، النقدية التي حصّلها ناقص ما دفعه للمتاجر وناقص ما تدين به هاتلي له (أرباحه، وثمن البضاعة التي دفعها في الطلبات المدفوعة مسبقًا)، مع المبالغ المقفلة التي لم يدفعها بعد. المندوب الذي رصيده لصالحه يُحسب صفرًا. قيمة الطلبات نفسها لا تُحسب. يجب ألا يتجاوز الحد الأقصى."
  },
  {
    "key": "DRIVER_CASH_CAP_MINOR",
    "label": "Maximum driver cash exposure",
    "labelAr": "الحد الأقصى للنقدية المستحقة على المندوب",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "No new orders for a driver once his net balance owed to Hatly (as in the warning) reaches this amount, or would pass it with Hatly's expected commission on his open cash orders and the new one. The order value is not counted. He can finish the orders he has.",
    "helpAr": "لا تُسند طلبات جديدة للمندوب عندما يصل صافي المستحق عليه لهاتلي (كما في التنبيه) إلى هذا المبلغ، أو سيتجاوزه بعمولة هاتلي المتوقعة على طلباته النقدية المفتوحة والطلب الجديد. قيمة الطلبات لا تُحسب. يمكنه إتمام الطلبات التي معه."
  },
  {
    "key": "DRIVER_ALLOWANCE_CAP_MINOR",
    "label": "Maximum outstanding daily allowance",
    "labelAr": "الحد الأقصى للعهدة اليومية القائمة",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Blocks additional allowance issuance if the current outstanding allowance plus the new amount would exceed the cap. Zero prevents issuance.",
    "helpAr": "يمنع صرف عهدة إضافية إذا تجاوز مجموع العهدة القائمة والمبلغ الجديد الحد الأقصى. الصفر يمنع الصرف."
  },
  {
    "key": "EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR",
    "label": "Maximum outstanding driver loans",
    "labelAr": "الحد الأقصى للسلف القائمة للمندوب",
    "type": "money",
    "unit": "EGP",
    "unitAr": "ج.م",
    "help": "Limits a driver's outstanding loans plus any new loan. Blank means no configured cap; Operations decides each loan. Loans remain separate from financial closing.",
    "helpAr": "يحدد الحد الأقصى لمجموع السلف القائمة والسلفة الجديدة للمندوب. عدم التحديد يعني عدم وجود حد مبرمج، وتُقرر العمليات كل سلفة. تظل السلف منفصلة عن التقفيل المالي.",
    "clearable": true
  },
  {
    "key": "MAX_BICYCLE_PICKUP_DISTANCE_METERS",
    "label": "Maximum bicycle pickup distance",
    "labelAr": "أقصى مسافة لاستلام الطلب بالدراجة",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Maximum eligible pickup distance for bicycle drivers, in meters. If unset, bicycle drivers are excluded from automatic ranking.",
    "helpAr": "أقصى مسافة مؤهلة لاستلام الطلب لمندوبي الدراجات بالمتر. عند عدم التحديد يُستبعد مندوبو الدراجات من الترتيب التلقائي."
  },
  {
    "key": "DISPATCH_PREFERRED_RADIUS_METERS",
    "label": "Preferred dispatch radius",
    "labelAr": "نطاق التوزيع المفضّل",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "Among eligible drivers within this radius of the first pickup, prefer the fewest active orders, then the nearest. If none is within the radius, use the nearest eligible driver. Blank = 3000 m; allowed 300–50000 m.",
    "helpAr": "يفضّل النظام من بين المندوبين المؤهلين داخل هذا النطاق من نقطة الاستلام الأولى الأقل في الطلبات النشطة، ثم الأقرب. عند عدم وجود مندوب داخله يختار أقرب مندوب مؤهل. الافتراضي 3000 متر؛ المسموح 300–50000 متر.",
    "clearable": true
  },
  {
    "key": "DISPATCH_ONE_ZONE_PER_DRIVER",
    "label": "One delivery zone per driver",
    "labelAr": "منطقة توصيل واحدة لكل مندوب",
    "type": "boolean",
    "help": "On: a driver who is carrying orders is only given another order automatically for the same delivery zone, or when the new drop-off is on their way (see the next setting). Operations can still assign any driver by hand after a warning. Unset defaults to Off.",
    "helpAr": "عند التفعيل لا يُسند للمندوب الذي يحمل طلبات طلبٌ جديد تلقائيًا إلا إذا كان في منطقة التوصيل نفسها، أو كان عنوان التسليم الجديد في طريقه (انظر الإعداد التالي). يمكن للعمليات الإسناد يدويًا لأي مندوب بعد تنبيه. الافتراضي متوقف."
  },
  {
    "key": "DISPATCH_ON_THE_WAY_METERS",
    "label": "\"On the way\" extra distance",
    "labelAr": "المسافة الإضافية المقبولة «في الطريق»",
    "type": "integer",
    "unit": "meters",
    "unitAr": "متر",
    "help": "With one delivery zone per driver on: an order from another zone (or an address with no zone) may still join a driver when dropping it off adds at most this much straight-line distance to an order they carry. Blank = 1500 m; allowed 0–10000 m.",
    "helpAr": "عند تفعيل منطقة واحدة لكل مندوب: يمكن إسناد طلب من منطقة أخرى (أو عنوان بلا منطقة) للمندوب إذا كان تسليمه يضيف بحدٍ أقصى هذه المسافة (خط مستقيم) لطريق طلب يحمله. الافتراضي 1500 متر؛ المسموح 0–10000 متر.",
    "clearable": true
  },
  {
    "key": "HATLY_SERVICE_ENABLED",
    "label": "Hatly (Buy from a place) open",
    "labelAr": "خدمة «هاتلي من مكان» متاحة",
    "type": "boolean",
    "help": "Off: customers see Hatly (Buy from a place) greyed out (on the home page, in every sector and on a closed or empty store's card) and cannot order it; Wasaly and store orders are not affected. Orders already placed continue normally.",
    "helpAr": "عند الإيقاف تظهر خدمة «هاتلي من مكان» للعملاء باللون الرمادي (في الصفحة الرئيسية وفي كل قسم وفي بطاقة المتجر المغلق أو الذي لا يحتوي على منتجات) ولا يمكن طلبها؛ ولا يتأثر «وصّلي لمكان» ولا طلبات المتاجر. الطلبات القائمة تستمر كالمعتاد.",
    "booleanDefault": true
  },
  {
    "key": "WASALY_SERVICE_ENABLED",
    "label": "Wasaly (Deliver to a place) open",
    "labelAr": "خدمة «وصّلي لمكان» متاحة",
    "type": "boolean",
    "help": "Off: customers see Wasaly greyed out and cannot order it; Hatly Service and store orders are not affected. Orders already placed continue normally.",
    "helpAr": "عند الإيقاف تظهر خدمة «وصّلي لمكان» للعملاء باللون الرمادي ولا يمكن طلبها؛ ولا تتأثر «هاتلي من مكان» ولا طلبات المتاجر. الطلبات القائمة تستمر كالمعتاد.",
    "booleanDefault": true
  },
  {
    "key": "STORE_CUSTOM_REQUESTS_ENABLED",
    "label": "Store custom requests open (the Hatly Service bubble)",
    "labelAr": "الطلبات المخصصة من المتاجر متاحة (فقاعة هاتلي)",
    "type": "boolean",
    "help": "Off: the Hatly bubble on every store's page is greyed out and customers cannot add a custom item to a store; ordering from store menus is not affected. A sector's own custom-request setting still applies when this is on.",
    "helpAr": "عند الإيقاف تظهر فقاعة «خدمة هاتلي» في صفحة كل متجر باللون الرمادي ولا يمكن للعميل إضافة طلب مخصص لمتجر؛ ولا يتأثر الطلب من قوائم المتاجر. عند التفعيل يظل إعداد الطلبات المخصصة لكل قسم ساريًا.",
    "booleanDefault": true
  },
  {
    "key": "WASALY_CONSENT_REQUIRED",
    "label": "Wasaly conditions must be accepted",
    "labelAr": "اشتراط موافقة العميل على شروط «وصّلي لمكان»",
    "type": "boolean",
    "help": "On: a Wasaly request is placed only after the customer accepts the forbidden-items conditions, and the acceptance is recorded. Turn off only in an emergency: Wasaly orders are then placed WITHOUT a consent record. Unset defaults to On.",
    "helpAr": "عند التفعيل لا يُنشأ طلب «وصّلي لمكان» إلا بعد موافقة العميل على شروط الممنوعات، وتُسجَّل الموافقة. أوقفه في الطوارئ فقط: ستُنشأ الطلبات دون تسجيل موافقة. الافتراضي مفعّل.",
    "clearable": true
  },
  {
    "key": "WASALY_PICKUP_PHOTO_REQUIRED",
    "label": "Wasaly pickup photo required",
    "labelAr": "صورة إلزامية عند استلام «وصّلي لمكان»",
    "type": "boolean",
    "help": "On: the driver must take at least one photo of a Wasaly item before marking it picked up. Turn off only in an emergency (a driver whose camera or upload fails). Unset defaults to On. Requires driver app 1.5.0 or later.",
    "helpAr": "عند التفعيل يجب على المندوب التقاط صورة واحدة على الأقل للغرض قبل تسجيل الاستلام. أوقفه في الطوارئ فقط (تعطل الكاميرا أو الرفع). الافتراضي مفعّل. يتطلب تطبيق المندوب 1.5.0 أو أحدث.",
    "clearable": true
  },
  {
    "key": "EARLY_DISPATCH_ENABLED",
    "label": "Early dispatch",
    "labelAr": "التوزيع المبكر",
    "type": "boolean",
    "help": "On: assign while the store prepares, at the later of store acceptance and expected ready time minus the lead time. Requires automatic dispatch. Unset defaults to Off. Requires a compatible driver app (build 11 or later).",
    "helpAr": "عند التفعيل يُسند الطلب أثناء التجهيز في الوقت الأبعد بين قبول المتجر وموعد الجاهزية المتوقع ناقص مهلة التوزيع المبكر. يتطلب التوزيع التلقائي. الافتراضي متوقف. يتطلب إصدارًا متوافقًا من تطبيق المندوب (البناء 11 أو أحدث)."
  },
  {
    "key": "DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES",
    "label": "Early dispatch lead time",
    "labelAr": "مهلة التوزيع المبكر",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "Minutes before expected readiness when early dispatch is enabled; never before store acceptance. Blank = 10; allowed 0–120 minutes.",
    "helpAr": "عدد الدقائق قبل موعد الجاهزية المتوقع عند تفعيل التوزيع المبكر؛ لا يتم الإسناد قبل قبول المتجر. الافتراضي 10 دقائق؛ المسموح 0–120 دقيقة.",
    "clearable": true
  },
  {
    "key": "DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES",
    "label": "Driver acknowledgement window",
    "labelAr": "مهلة تأكيد استلام الإسناد",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "Time for a driver to acknowledge a manual or automatic assignment. Overdue assignments alert Operations; with automatic dispatch enabled, eligible unacknowledged orders can be reoffered to another available driver. Blank = 5; allowed 1–30 minutes. New assignments only.",
    "helpAr": "مهلة تأكيد المندوب للإسناد اليدوي أو التلقائي. عند تجاوزها تُنبّه العمليات؛ ومع تفعيل التوزيع التلقائي يمكن إعادة إسناد الطلب المؤهل غير المؤكّد إلى مندوب آخر متاح. الافتراضي 5 دقائق؛ المسموح 1–30 دقيقة. للإسنادات الجديدة فقط.",
    "clearable": true
  },
  {
    "key": "DRIVER_PRESENCE_STALE_MINUTES",
    "label": "Driver app silent alert",
    "labelAr": "تنبيه انقطاع اتصال تطبيق المندوب",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "Alerts Operations when a driver with an active order has not contacted the server for this many minutes. Blank disables the inactivity alert; switching offline can still alert. Allowed 2–240 minutes. Does not cancel or reassign orders.",
    "helpAr": "يُنبه العمليات عند انقطاع اتصال تطبيق مندوب لديه طلب نشط بالخادم لهذه المدة. عدم التحديد يوقف تنبيه الانقطاع، وقد يظل تغيير الحالة إلى غير متصل سببًا للتنبيه. المسموح 2–240 دقيقة. لا يُلغى الطلب أو يُعاد إسناده تلقائيًا بسبب هذا التنبيه.",
    "clearable": true
  },
  {
    "key": "MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES",
    "label": "Transfer verification window",
    "labelAr": "مهلة التحقق من التحويل",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "Unverified InstaPay/Vodafone Cash orders are automatically cancelled after this time from placement; stock is released. Late money is reviewed for refund, not order reactivation. Blank disables automatic cancellation; allowed 15–10080 minutes.",
    "helpAr": "تُلغى تلقائيًا طلبات إنستاباي أو فودافون كاش غير المتحقق من تحويلها بعد هذه المدة من إنشاء الطلب، ويُحرّر المخزون. تُراجع التحويلات المتأخرة لاستردادها لا لإعادة تنشيط الطلب. عدم التحديد يوقف الإلغاء التلقائي؛ المسموح 15–10080 دقيقة.",
    "clearable": true
  },
  {
    "key": "LOYALTY_POINTS_PER_EGP",
    "label": "Loyalty points per EGP",
    "labelAr": "نقاط الولاء لكل جنيه",
    "type": "integer",
    "unit": "points",
    "unitAr": "نقطة",
    "help": "Points earned per EGP of eligible product spending. Blank = 1 point per EGP; separate from the wallet conversion rate.",
    "helpAr": "عدد النقاط المكتسبة لكل جنيه من قيمة المنتجات المؤهلة. الافتراضي نقطة واحدة لكل جنيه؛ وهو مستقل عن معدل التحويل إلى المحفظة."
  },
  {
    "key": "LOYALTY_WALLET_CONVERSION_POINTS_PER_EGP",
    "label": "Loyalty-to-wallet conversion rate",
    "labelAr": "معدل تحويل نقاط الولاء للمحفظة",
    "type": "integer",
    "unit": "points per EGP",
    "unitAr": "نقطة لكل جنيه",
    "help": "Number of points needed to obtain 1 EGP of wallet credit; also the minimum conversion threshold. Blank = 100 points per EGP.",
    "helpAr": "عدد النقاط اللازمة للحصول على جنيه واحد في المحفظة، وهو أيضًا الحد الأدنى للتحويل. الافتراضي 100 نقطة لكل جنيه."
  },
  {
    "key": "CHECKOUT_QUOTE_TTL_SECONDS",
    "label": "Checkout quote validity",
    "labelAr": "مدة صلاحية عرض سعر الطلب",
    "type": "integer",
    "unit": "seconds",
    "unitAr": "ثانية",
    "help": "How long a checkout delivery quote remains valid, in seconds. Blank = 900 seconds (15 minutes). A new quote is needed after expiry.",
    "helpAr": "مدة صلاحية عرض رسوم التوصيل عند إتمام الطلب بالثواني. الافتراضي 900 ثانية (15 دقيقة). يلزم عرض جديد بعد انتهاء الصلاحية."
  },
  {
    "key": "ETA_RANGE_BUFFER_MINUTES",
    "label": "Estimated delivery time buffer",
    "labelAr": "هامش نطاق وقت التوصيل المتوقع",
    "type": "integer",
    "unit": "minutes",
    "unitAr": "دقيقة",
    "help": "Adds minutes to the estimated delivery time to form its upper bound. Blank means show one estimate rather than invent a range.",
    "helpAr": "عدد الدقائق المضافة إلى وقت التوصيل المتوقع لتحديد الحد الأعلى للنطاق. عدم التحديد يعني عرض وقت تقديري واحد دون اختلاق نطاق."
  },
  {
    "key": "CUSTOMER_SERVICE_WHATSAPP_NUMBER",
    "label": "Customer service WhatsApp number",
    "labelAr": "رقم واتساب خدمة العملاء",
    "type": "string",
    "help": "Customer support contact; required alongside the transfer destination for manual transfer. Also the fallback contact for drivers if no Operations phone is set.",
    "helpAr": "رقم التواصل مع خدمة العملاء؛ يلزم مع بيانات وجهة التحويل لتفعيل التحويل اليدوي. ويُستخدم أيضًا بديلًا لرقم العمليات للمندوبين إذا لم يُحدَّد."
  },
  {
    "key": "OPERATIONS_CONTACT_PHONE",
    "label": "Operations phone for drivers",
    "labelAr": "رقم العمليات للمندوبين",
    "type": "string",
    "help": "Number dialed by Call Operations in the driver app. Blank uses customer service contact; if both are absent the action is hidden.",
    "helpAr": "الرقم الذي يتصل به المندوب من زر الاتصال بالعمليات. عند عدم التحديد يُستخدم رقم خدمة العملاء؛ وإذا لم يتوفر الرقمان يُخفى الزر.",
    "clearable": true
  }
];


type SettingsGroup = 'customers' | 'orders' | 'fees' | 'dispatch' | 'driverMoney' | 'payments';
const GROUPS: Array<{ id: SettingsGroup; en: string; ar: string; helpEn: string; helpAr: string }> = [
  { id: 'customers', en: 'Customers & contact', ar: 'العملاء والتواصل', helpEn: 'Sign-up verification, SMS codes, support numbers and loyalty points.', helpAr: 'التحقق عند التسجيل وأكواد SMS وأرقام التواصل ونقاط الولاء.' },
  { id: 'orders', en: 'Orders & checkout', ar: 'الطلبات والدفع', helpEn: 'What a customer can order and how checkout behaves.', helpAr: 'ما يمكن للعميل طلبه وطريقة عمل صفحة الدفع.' },
  { id: 'fees', en: 'Delivery fees & routes', ar: 'رسوم التوصيل والمسارات', helpEn: 'How delivery is priced, for stores and for Hatly / Wasally.', helpAr: 'طريقة تسعير التوصيل للمتاجر ولهاتلي ووصّلي.' },
  { id: 'dispatch', en: 'Dispatch & drivers', ar: 'التوزيع والمندوبون', helpEn: 'How orders reach drivers and how quickly drivers must respond.', helpAr: 'كيف تصل الطلبات للمندوبين ومدة استجابتهم.' },
  { id: 'driverMoney', en: 'Driver money', ar: 'أموال المندوبين', helpEn: 'Cash limits, allowances, loans and driver settlements.', helpAr: 'حدود النقدية والبدلات والسلف وتسويات المندوبين.' },
  { id: 'payments', en: 'Payments & settlements', ar: 'المدفوعات والتسويات', helpEn: 'Manual transfer details and store settlements.', helpAr: 'بيانات التحويل اليدوي وتسويات المتاجر.' },
];
const GROUP_OF: Record<string, SettingsGroup> = {
  SMS_CUSTOMER_SIGNUP_ENABLED: 'customers', SMS_CUSTOMER_RESET_ENABLED: 'customers', SMS_DRIVER_RESET_ENABLED: 'customers', SMS_STORE_STAFF_RESET_ENABLED: 'customers', SMS_OPS_STAFF_RESET_ENABLED: 'customers',
  CUSTOMER_SERVICE_WHATSAPP_NUMBER: 'customers', OPERATIONS_CONTACT_PHONE: 'customers', LOYALTY_POINTS_PER_EGP: 'customers', LOYALTY_WALLET_CONVERSION_POINTS_PER_EGP: 'customers',
  MULTI_VENDOR_ORDERS_ENABLED: 'orders', PRICE_CONFIRMATION_WINDOW_MINUTES: 'orders', PRICE_CONFIRMATION_REQUIRED: 'orders', VOICE_NOTE_MAX_SECONDS: 'orders', CHECKOUT_QUOTE_TTL_SECONDS: 'orders', ETA_RANGE_BUFFER_MINUTES: 'orders',
  REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 'fees', REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 'fees', REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 'fees', HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER: 'fees',
  REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS: 'fees', REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR: 'fees', REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR: 'fees',
  ADDRESS_CHECK_TOWN_FAR_METERS: 'fees', ADDRESS_CHECK_TOWN_MARGIN_METERS: 'fees', ADDRESS_CHECK_VILLAGE_FAR_METERS: 'fees', ADDRESS_CHECK_VILLAGE_MARGIN_METERS: 'fees', ADDRESS_CHECK_VILLAGE_ALWAYS_METERS: 'fees',
  AUTOMATIC_DISPATCH_ENABLED: 'dispatch', EARLY_DISPATCH_ENABLED: 'dispatch', HATLY_SERVICE_ENABLED: 'orders', WASALY_SERVICE_ENABLED: 'orders', STORE_CUSTOM_REQUESTS_ENABLED: 'orders', WASALY_CONSENT_REQUIRED: 'orders', WASALY_PICKUP_PHOTO_REQUIRED: 'dispatch', DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES: 'dispatch', DISPATCH_PREFERRED_RADIUS_METERS: 'dispatch',
  DISPATCH_ONE_ZONE_PER_DRIVER: 'dispatch', DISPATCH_ON_THE_WAY_METERS: 'dispatch',
  DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES: 'dispatch', DRIVER_PRESENCE_STALE_MINUTES: 'dispatch', MAX_BICYCLE_PICKUP_DISTANCE_METERS: 'dispatch',
  DRIVER_CASH_WARNING_MINOR: 'driverMoney', DRIVER_CASH_CAP_MINOR: 'driverMoney', DRIVER_ALLOWANCE_CAP_MINOR: 'driverMoney', EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR: 'driverMoney', DRIVER_SETTLEMENT_FREQUENCY: 'driverMoney',
  MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES: 'payments', VENDOR_SETTLEMENT_FREQUENCY: 'payments',
};

function ConfigRow({ field }: { field: ConfigFieldDef }) {
  const { t } = useLang();
  const [value, setValue] = useState<string>('');
  const [loaded, setLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Once the admin has edited the field, a load that resolves later (e.g. React StrictMode's second effect run in development)
  // must never overwrite what they typed — otherwise "Save" could silently store the old value instead of theirs.
  const edited = useRef(false);

  async function load() {
    setError(null);
    try {
      const raw = await getBusinessConfigValue<unknown>(field.key);
      if (!edited.current) setValue(raw === null || raw === undefined ? (field.booleanDefault === undefined ? '' : String(field.booleanDefault)) : field.type === 'money' ? minorToEgpInput(Number(raw)) : field.type === 'km' ? String(Number(raw) / 1000) : String(raw));
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to load.', 'تعذّر التحميل.')));
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.key]);

  async function handleSave() {
    if (isSaving) return;
    setError(null);
    setSaved(false);
    let parsed: unknown = value;
    if (field.type === 'integer') {
      const n = Number(value);
      if (value.trim() === '' || !Number.isFinite(n)) {
        setError(t('Enter a valid number.', 'أدخل رقمًا صالحًا.'));
        return;
      }
      parsed = n;
    } else if (field.type === 'money') {
      const p = parseEgpToMinorAllowZero(value);
      if (!p.ok) {
        setError(t('Enter an amount in EGP, e.g. 10 or 10.50.', 'أدخل مبلغًا بالجنيه المصري، مثل 10 أو 10.50.'));
        return;
      }
      parsed = p.minor;
    } else if (field.type === 'km') {
      const km = Number(value.trim());
      if (!/^\d+(\.\d)?$/.test(value.trim()) || !(km >= 0.1) || km > 100) {
        setError(t('Enter a distance in km from 0.1 to 100, e.g. 3 or 2.5.', 'أدخل مسافة بالكيلومتر من 0.1 إلى 100، مثل 3 أو 2.5.'));
        return;
      }
      parsed = Math.round(km * 10) * 100;
    } else if (field.type === 'decimal') {
      const n = Number(value);
      if (!/^\d+(\.\d{1,4})?$/.test(value.trim()) || !(n > 0) || n > 10) {
        setError(t('Enter a positive number up to 10 (e.g. 1.5).', 'أدخل رقمًا موجبًا لا يتجاوز 10 (مثل 1.5).'));
        return;
      }
      parsed = n;
    } else if (field.type === 'boolean') {
      if (!value) { setError(t('Select On or Off.', 'اختر التفعيل أو الإيقاف.')); return; }
      parsed = value === 'true';
    }
    setIsSaving(true);
    try {
      await setBusinessConfigValue(field.key, parsed);
      setSaved(true);
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to save.', 'تعذّر الحفظ.')));
    } finally {
      setIsSaving(false);
    }
  }

  async function handleClear() {
    if (isSaving) return;
    setError(null);
    setSaved(false);
    setIsSaving(true);
    try {
      await clearBusinessConfigValue(field.key);
      edited.current = false;
      setValue('');
      setSaved(true);
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to clear.', 'تعذّر المسح.')));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div data-testid={`config-row-${field.key}`} className="grid min-w-0 gap-2 border-b py-3 last:border-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,auto)] lg:items-center">
      <div className="min-w-0">
        <p className="text-sm font-medium">{t(field.label, field.labelAr)}</p>
        <p className="mt-1 break-words text-xs text-gray-500">{t(field.help, field.helpAr)}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {!loaded ? (
          <span className="text-xs text-gray-400">{t('Loading...', 'جارٍ التحميل...')}</span>
        ) : field.type === 'boolean' ? (
          <select
            value={value}
            onChange={(e) => { edited.current = true; setValue(e.target.value); setSaved(false); }}
            className="min-h-[40px] rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
          >
            {field.booleanDefault === undefined && <option value="">{t('Unset', 'غير محدد')}</option>}
            <option value="true">{t('ON', 'مفعّل')}</option>
            <option value="false">{t('OFF', 'متوقف')}</option>
          </select>
        ) : field.type === 'enum' && field.options ? (
          <select
            value={value}
            onChange={(e) => { edited.current = true; setValue(e.target.value); setSaved(false); }}
            className="min-h-[40px] rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
          >
            <option value="">{t('Unset', 'غير محدد')}</option>
            {field.options.map((o) => (
              <option key={o} value={o}>
                {o === 'WEEKLY' ? t('Weekly', 'أسبوعيًا') : o === 'MONTHLY' ? t('Monthly', 'شهريًا') : o}
              </option>
            ))}
          </select>
        ) : (
          <input
            type={field.type === 'integer' ? 'number' : 'text'}
            inputMode={field.type === 'decimal' || field.type === 'money' || field.type === 'km' ? 'decimal' : undefined}
            data-testid={`config-input-${field.key}`}
            value={value}
            onChange={(e) => { edited.current = true; setValue(e.target.value); setSaved(false); }}
            className="min-h-[40px] w-40 rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
          />
        )}
        {field.unit && <span className="text-xs text-gray-400">{t(field.unit, field.unitAr ?? field.unit)}</span>}
        <button
          onClick={handleSave}
          disabled={isSaving || !loaded}
          className="min-h-[40px] rounded-lg bg-hatly-orange px-4 py-1 text-sm font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40"
        >
          {isSaving ? t('Saving...', 'جارٍ الحفظ...') : t('Save', 'حفظ')}
        </button>
        {field.clearable && (
          <button
            onClick={handleClear}
            disabled={isSaving || !loaded}
            data-testid={`config-clear-${field.key}`}
            className="min-h-[40px] rounded-lg border border-gray-300 px-3 py-1 text-sm text-gray-700 disabled:opacity-50 hover:bg-gray-50"
          >
            {t('Clear', 'مسح')}
          </button>
        )}
        {saved && <span className="text-xs text-green-700">{t('Saved', 'تم الحفظ')}</span>}
        {error && <span className="text-xs text-red-600">{error}</span>}
      </div>
    </div>
  );
}


const ROUTE_AR: Record<string, [string, string]> = {"HATLY_SERVICE_DEFAULT_PICKUP_LOCATION":["هاتلي — نقطة البداية الافتراضية","نقطة بداية طلب هاتلي من مكان عندما لا يحدد العميل نقطة بداية أخرى."],"HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION":["هاتلي — الوجهة الافتراضية","وجهة طلب هاتلي عندما لا يحدد العميل وجهة أخرى."],"WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION":["وصّلي — الوجهة الافتراضية","وجهة طلب وصّلي لمكان عندما لا يحدد العميل وجهة أخرى. يختار العميل دائمًا مكان الاستلام."]};
const routeValidationAr: Record<string, string> = {"Enter the label customers will see (e.g. the place name).":"أدخل الاسم الذي سيظهر للعملاء (مثل اسم المكان).","The label can be at most 120 characters.":"يجب ألا يتجاوز الاسم 120 حرفًا.","Latitude and longitude must be decimal numbers (e.g. 30.4181 and 31.5622).":"يجب إدخال خط العرض وخط الطول كأرقام عشرية (مثل 30.4181 و31.5622).","Latitude must be between 21.9 and 31.7 (Egypt). Latitude and longitude may be swapped.":"يجب أن يكون خط العرض بين 21.9 و31.7 (مصر). تحقق من عدم عكس الإحداثيات.","Longitude must be between 24.6 and 36.9 (Egypt). Latitude and longitude may be swapped.":"يجب أن يكون خط الطول بين 24.6 و36.9 (مصر). تحقق من عدم عكس الإحداثيات."};
const STATUS_TEXT: Record<RouteDefaultStatus, { text: string; className: string }> = {
  NOT_CONFIGURED: { text: 'Not configured — customers must choose this point themselves', className: 'text-amber-700' },
  CONFIGURED: { text: 'Configured', className: 'text-green-700' },
  INVALID: { text: 'Stored value is invalid — it is ignored until you save a valid one', className: 'text-red-700' },
};

/** One default route location: status, the three fields, Save (validated here and again by the backend) and Clear. */
function RouteDefaultRow({ def, onChanged }: { def: RouteDefaultDef; onChanged: (key: string, raw: unknown) => void }) {
  const { t } = useLang();
  const [form, setForm] = useState<RouteDefaultForm>({ ...EMPTY_ROUTE_DEFAULT_FORM });
  const [status, setStatus] = useState<RouteDefaultStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await getBusinessConfigValue<unknown>(def.key);
        if (cancelled) return;
        setStatus(statusOf(raw));
        setForm(formFromValue(raw));
        onChanged(def.key, raw);
      } catch (err: any) {
        if (!cancelled) setError(apiErrorMessage(err, t("Failed to load.", "تعذّر التحميل.")));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.key]);

  function edit(patch: Partial<RouteDefaultForm>) {
    setForm((f) => ({ ...f, ...patch }));
    setNote(null);
  }

  async function save() {
    if (busy) return;
    setError(null);
    setNote(null);
    const built = buildRouteDefault(form);
    if (!built.ok) {
      setError(t(built.error, routeValidationAr[built.error] ?? built.error));
      return;
    }
    setBusy(true);
    try {
      await setBusinessConfigValue(def.key, built.value);
      setStatus('CONFIGURED');
      setForm(formFromValue(built.value));
      onChanged(def.key, built.value);
      setNote(t("Saved. New quotes use it immediately; placed orders keep the route they were frozen with.", "تم الحفظ. تستخدم عروض الأسعار الجديدة هذا الموقع فورًا، وتحتفظ الطلبات القائمة بمسارها الأصلي."));
    } catch (err: any) {
      setError(apiErrorMessage(err, t("Failed to save.", "تعذّر الحفظ.")));
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (busy) return;
    if (!window.confirm(t(`Clear "${def.title}"? Customers will then have to choose this point themselves.`, `مسح «${ROUTE_AR[def.key]?.[0] ?? def.title}»؟ سيحتاج العملاء إلى اختيار هذه النقطة بأنفسهم.`))) return;
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      await clearBusinessConfigValue(def.key);
      setStatus('NOT_CONFIGURED');
      setForm({ ...EMPTY_ROUTE_DEFAULT_FORM });
      onChanged(def.key, null);
      setNote(t("Cleared.", "تم المسح."));
    } catch (err: any) {
      setError(apiErrorMessage(err, t("Failed to clear.", "تعذّر المسح.")));
    } finally {
      setBusy(false);
    }
  }

  const s = status ? STATUS_TEXT[status] : null;
  return (
    <div className="border-b py-3 last:border-0" data-testid={`route-default-${def.key}`}>
      <p className="text-sm font-medium">{t(def.title, ROUTE_AR[def.key]?.[0] ?? def.title)}</p>
      <p className="text-xs text-gray-500">{t(def.help, ROUTE_AR[def.key]?.[1] ?? def.help)}</p>
      <p className={`mt-1 text-xs ${s?.className ?? 'text-gray-400'}`} data-testid={`route-default-status-${def.key}`}>
        {s && status ? t(s.text, { NOT_CONFIGURED: 'غير محدد — يجب أن يختار العملاء هذه النقطة بأنفسهم', CONFIGURED: 'تم التحديد', INVALID: 'القيمة المحفوظة غير صالحة — يتم تجاهلها حتى حفظ قيمة صالحة' }[status]) : t('Loading...', 'جارٍ التحميل...')}
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_8rem_1fr]">
        <input
          aria-label={`${def.title} latitude`}
          data-testid={`route-default-lat-${def.key}`}
          inputMode="decimal"
          placeholder={t("Latitude", "خط العرض")}
          value={form.latitude}
          onChange={(e) => edit({ latitude: e.target.value })}
          className="rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
        />
        <input
          aria-label={`${def.title} longitude`}
          data-testid={`route-default-lng-${def.key}`}
          inputMode="decimal"
          placeholder={t("Longitude", "خط الطول")}
          value={form.longitude}
          onChange={(e) => edit({ longitude: e.target.value })}
          className="rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
        />
        <input
          aria-label={`${def.title} label`}
          data-testid={`route-default-label-${def.key}`}
          maxLength={120}
          placeholder={t("Label customers see (e.g. the place name)", "الاسم الذي يظهر للعملاء (مثل اسم المكان)")}
          value={form.label}
          onChange={(e) => edit({ label: e.target.value })}
          className="rounded-lg border px-2 py-1 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={busy || status === null} className="rounded-lg bg-hatly-orange px-3 py-1 text-xs font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40">
          {busy ? t("Working...", "جارٍ التنفيذ...") : t("Save", "حفظ")}
        </button>
        <button onClick={clear} disabled={busy || status === null || status === 'NOT_CONFIGURED'} className="rounded-lg border px-3 py-1 text-xs disabled:opacity-50 border-gray-300 bg-white font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40">
          {t("Clear", "مسح")}
        </button>
        {note && <span className="text-xs text-green-700">{note}</span>}
        {error && <span className="text-xs text-red-600" role="alert">{error}</span>}
      </div>
    </div>
  );
}

/**
 * PD-012. Where Hatly and Wasally routes start and end when the customer does not choose. Hatly has an origin and a destination
 * default; Wasally only a destination default (a Wasally pick-up is always the customer's choice). Nothing is pre-filled or invented:
 * until a default is saved the customer app asks the customer to choose that point.
 */
/**
 * PD-026 (owner request 2026-12-06): the delivery-fee formula in plain words, numbered like the settings' hints. Mirrors
 * `distanceFeeFormula` and `farStoreSurcharge` in the backend's delivery-fee-calculation.service.ts.
 */
function FeeFormulaBox() {
  const { t } = useLang();
  const steps: Array<[string, string]> = [
    ['Distance fee = the first "Full rate up to" km × "Delivery price per 100 m" + the rest of the distance × "Long-distance price per 100 m" (the full price when blank).',
      'رسوم المسافة = أول «السعر الكامل حتى» كم × «سعر التوصيل لكل 100 متر» + باقي المسافة × «سعر المسافات الطويلة لكل 100 متر» (السعر الكامل إذا كان فارغًا).'],
    ['If it is less than the "Minimum distance-based delivery fee", the minimum is charged.', 'إذا كانت أقل من «الحد الأدنى لرسوم التوصيل حسب المسافة» يُحسب الحد الأدنى.'],
    ['If a "Maximum distance-based delivery fee" is set and the fee is more, the maximum is charged.', 'إذا تم تحديد «الحد الأقصى لرسوم التوصيل حسب المسافة» وكانت الرسوم أكثر منه يُحسب الحد الأقصى.'],
    ['+ Far-store surcharge = (distance from the hub to the first store − the free radius) × the surcharge per km. The hub, free radius and surcharge are set per service area (Service areas → Edit).',
      '+ رسوم المتجر البعيد = (المسافة من المقر إلى أول متجر − نطاق المجان) × الرسوم لكل كم. المقر ونطاق المجان والرسوم تُحدد لكل منطقة خدمة (مناطق الخدمة ← تعديل).'],
    ['+ "Additional vendor delivery fee" × (number of stores − 1).', '+ «رسوم التوصيل لكل متجر إضافي» × (عدد المتاجر − 1).'],
    ['Hatly / Wasally: (steps 1–4) × the "Hatly & Wasally delivery fee multiplier".', 'هاتلي / وصّلي: (الخطوات 1–4) × «معامل رسوم توصيل هاتلي ووصّلي».'],
  ];
  return (
    <div className="mt-3 rounded-lg border border-orange-200 bg-orange-50/60 p-3 text-xs text-gray-700" data-testid="fee-formula">
      <p className="text-sm font-semibold text-gray-900">{t('How the delivery fee is calculated', 'طريقة حساب رسوم التوصيل')}</p>
      <ol className="mt-2 list-decimal space-y-1 ps-5">
        {steps.map(([en, ar], i) => <li key={i}>{t(en, ar)}</li>)}
      </ol>
      <p className="mt-2">{t(
        'Distance: the road route (store → customer; with several stores, from the farthest store through the others) when a routing service is connected, otherwise the straight line × 1.3. Rounded to 100 m (20 m or less is dropped). The customer point (store orders, Hatly and Wasally alike) is the address map pin when the customer placed it and it matches the chosen neighborhood / village, or the customer kept it after the address check; otherwise the neighborhood / village centre point. Only a village with no centre point uses its fixed "fee for this area".',
        'المسافة: مسار الطريق (المتجر ← العميل؛ ومع عدة متاجر من أبعد متجر مرورًا بالباقي) عند ربط خدمة الخرائط، وإلا الخط المستقيم × 1.3. تُقرَّب إلى 100 متر (20 مترًا أو أقل تُهمل). نقطة العميل (لطلبات المتاجر وهاتلي ووصّلي على حد سواء) هي دبوس العنوان على الخريطة إذا وضعه العميل وكان مطابقًا للحي / القرية المختارة، أو أبقاه العميل بعد فحص العنوان؛ وإلا نقطة منتصف الحي / القرية. والقرية التي ليس لها نقطة منتصف فقط تُحسب برسوم المنطقة الثابتة.',
      )}</p>
      <p className="mt-2">{t(
        'Example (1.00 per 100 m, full rate up to 3 km, 0.40 after, minimum 15, store at the hub): 15.6 km → 3 × 10 + 12.6 × 4 = 80.40 EGP; 1.2 km → 12 EGP → minimum 15 EGP. Changes apply to new quotes only; orders already placed keep their fee.',
        'مثال (1.00 لكل 100 متر، السعر الكامل حتى 3 كم، 0.40 بعدها، الحد الأدنى 15، المتجر عند المقر): 15.6 كم ← 3 × 10 + 12.6 × 4 = 80.40 ج.م؛ 1.2 كم ← 12 ج.م ← الحد الأدنى 15 ج.م. التغييرات تسري على الأسعار الجديدة فقط؛ الطلبات القائمة تحتفظ برسومها.',
      )}</p>
    </div>
  );
}

/**
 * PD-035 (owner decision 2026-12-12): the address check in plain words. Mirrors evaluatePin in the backend's
 * addresses/address-pin-check.service.ts.
 */
function AddressCheckBox() {
  const { t } = useLang();
  return (
    <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50/60 p-3 text-xs text-gray-700" data-testid="address-check-box">
      <p className="text-sm font-semibold text-gray-900">{t('Address check', 'فحص العنوان')}</p>
      <p className="mt-1">{t(
        'When a customer saves an address with a map pin, the app compares the pin with the centre of the neighborhood / village they chose. If the pin is far from it and clearly nearer another one, the app asks "Switch or keep?". It is only a suggestion: the customer can keep both, and is not asked again for that address. Each delivery zone is a Town or Villages (Delivery zones → open the zone), which picks the distances below.',
        'عندما يحفظ العميل عنوانًا بدبوس على الخريطة، يقارن التطبيق الدبوس بمنتصف الحي / القرية المختارة. إذا كان الدبوس بعيدًا عنه وأقرب بوضوح لحي آخر، يسأل التطبيق «غيّر ولا سيبهم؟». هو اقتراح فقط: يمكن للعميل الإبقاء على الاثنين، ولا يُسأل مرة أخرى لهذا العنوان. كل منطقة توصيل إما مدينة أو قرى (مناطق التوصيل ← افتح المنطقة)، وهذا يحدد المسافات أدناه.',
      )}</p>
      <ul className="mt-1 list-disc space-y-1 ps-5">
        <li>{t('Town: ask when the pin is farther than the town distance AND another centre is nearer by the town margin (defaults 300 m and 100 m).', 'المدينة: اسأل إذا كان الدبوس أبعد من مسافة المدينة وكان منتصف آخر أقرب بهامش المدينة (الافتراضي 300 متر و100 متر).')}</li>
        <li>{t('Village: the same with the village values (700 m and 300 m), and always ask beyond 1500 m.', 'القرية: نفس الشيء بقيم القرية (700 متر و300 متر)، واسأل دائمًا لو أبعد من 1500 متر.')}</li>
        <li>{t('A pin the customer did not move is not saved. Addresses saved by older app versions keep the neighborhood centre for the price until the customer answers once at checkout.', 'الدبوس الذي لم يحركه العميل لا يُحفظ. العناوين المحفوظة من إصدارات أقدم من التطبيق تُسعَّر من منتصف الحي حتى يجيب العميل مرة واحدة عند الدفع.')}</li>
      </ul>
    </div>
  );
}

function RouteDefaultsCard() {
  const { t } = useLang();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [loadedKeys, setLoadedKeys] = useState<Set<string>>(new Set());
  const onChanged = (key: string, raw: unknown) => {
    setValues((v) => ({ ...v, [key]: raw }));
    setLoadedKeys((k) => new Set(k).add(key));
  };
  const missing = ROUTE_DEFAULT_DEFS.filter((d) => loadedKeys.has(d.key) && statusOf(values[d.key]) !== 'CONFIGURED');
  return (
    <div className="mt-6 rounded-xl border bg-white p-4 border-gray-200 shadow-sm" data-testid="route-defaults-card">
      <h2 className="font-semibold">{t("Hatly & Wasally default route points", "نقاط المسار الافتراضية لهاتلي ووصّلي")}</h2>
      <p className="mt-1 text-xs text-gray-500">
        {t("Every Hatly / Wasally request goes from an origin to a destination. Each end is the customer's own choice; when they do not choose one, the default below is used. Hatly and Wasally keep separate defaults. A default is never taken from the customer's address, and nothing is filled in for you: enter the real coordinates and the name customers will see.", "ينطلق كل طلب هاتلي أو وصّلي من نقطة بداية إلى وجهة. يختار العميل كل نقطة، وعندما لا يختارها تُستخدم القيمة الافتراضية أدناه. لكل خدمة إعداداتها المستقلة. لا يُستخدم عنوان العميل تلقائيًا ولا تُملأ القيم مسبقًا: أدخل الإحداثيات الفعلية واسم الموقع الذي سيظهر للعملاء.")}
      </p>
      {missing.length > 0 && (
        <p className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800" data-testid="route-defaults-missing">
          {t('Still to enter:', 'لم يتم تحديد:')} {missing.map((d) => t(d.title, ROUTE_AR[d.key]?.[0] ?? d.title)).join(' · ')}.
        </p>
      )}
      <div className="mt-2">
        {ROUTE_DEFAULT_DEFS.map((def) => (
          <RouteDefaultRow key={def.key} def={def} onChanged={onChanged} />
        ))}
      </div>
    </div>
  );
}

/** M3a (Launch-Readiness Gap Audit, G-28). `{ label, phoneOrAccountNumber, accountName? }` — see BusinessConfigKey's own doc comment. Until set, Manual Transfer fails closed. */
function ManualTransferDestinationForm() {
  const { t } = useLang();
  const KEY = 'MANUAL_TRANSFER_DESTINATION';
  const [label, setLabel] = useState('');
  const [phoneOrAccountNumber, setPhoneOrAccountNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function load() {
    setError(null);
    try {
      const raw = await getBusinessConfigValue<{ label?: string; phoneOrAccountNumber?: string; accountName?: string }>(KEY);
      setLabel(raw?.label ?? '');
      setPhoneOrAccountNumber(raw?.phoneOrAccountNumber ?? '');
      setAccountName(raw?.accountName ?? '');
    } catch (err: any) {
      setError(apiErrorMessage(err, t("Failed to load.", "تعذّر التحميل.")));
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (isSaving) return;
    if (!label.trim() || !phoneOrAccountNumber.trim()) {
      setError(t("Label and phone/account number are required.", "اسم الوجهة ورقم الهاتف أو الحساب مطلوبان."));
      return;
    }
    setError(null);
    setSaved(false);
    setIsSaving(true);
    try {
      await setBusinessConfigValue(KEY, { label: label.trim(), phoneOrAccountNumber: phoneOrAccountNumber.trim(), accountName: accountName.trim() || undefined });
      setSaved(true);
    } catch (err: any) {
      setError(apiErrorMessage(err, t("Failed to save.", "تعذّر الحفظ.")));
    } finally {
      setIsSaving(false);
    }
  }

  if (!loaded) return <p className="text-sm text-gray-500">{t("Loading...", "جارٍ التحميل...")}</p>;

  return (
    <form onSubmit={handleSave} className="space-y-2">
      <input value={label} onChange={(e) => { setLabel(e.target.value); setSaved(false); }} placeholder={t("Label (e.g. InstaPay)", "اسم الوجهة (مثل إنستاباي)")} className="w-full rounded-lg border px-2 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100" />
      <input value={phoneOrAccountNumber} onChange={(e) => { setPhoneOrAccountNumber(e.target.value); setSaved(false); }} placeholder={t("Phone or account number", "رقم الهاتف أو الحساب")} className="w-full rounded-lg border px-2 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100" />
      <input value={accountName} onChange={(e) => { setAccountName(e.target.value); setSaved(false); }} placeholder={t("Account name (optional)", "اسم صاحب الحساب (اختياري)")} className="w-full rounded-lg border px-2 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100" />
      {error && <p className="text-sm text-red-600">{error}</p>}
      {saved && <p className="text-sm text-green-700">{t("Saved.", "تم الحفظ.")}</p>}
      <button type="submit" disabled={isSaving} className="rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40">
        {isSaving ? t("Saving...", "جارٍ الحفظ...") : t("Save", "حفظ")}
      </button>
    </form>
  );
}

/**
 * Owner UAT 2026-11-28 (MT-01 point 2): Hatly's own receiving number for each transfer app. Once saved, an app left blank is NOT offered at
 * checkout. Clearing the whole setting goes back to one number (the destination above) for every app.
 */
function TransferAppNumbersForm() {
  const { t } = useLang();
  const KEY = 'MANUAL_TRANSFER_METHOD_NUMBERS';
  const [values, setValues] = useState<Record<string, string>>({});
  const [isSet, setIsSet] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const raw = await getBusinessConfigValue<Record<string, string>>(KEY);
      setIsSet(!!raw && typeof raw === 'object');
      setValues(raw && typeof raw === 'object' ? raw : {});
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to load.', 'تعذّر التحميل.')));
    } finally {
      setLoaded(true);
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const clean: Record<string, string> = {};
    for (const code of WALLET_CODES) {
      const v = (values[code] ?? '').trim();
      if (v && !/^[0-9+ ]{6,20}$/.test(v)) return setError(t(`${walletWords(code, t)}: digits only.`, `${walletWords(code, t)}: أرقام فقط.`));
      if (v) clean[code] = v;
    }
    setBusy(true); setError(null); setSaved(null);
    try {
      await setBusinessConfigValue(KEY, clean, 'Hatly receiving number per transfer app; an app without a number is not offered at checkout.');
      setIsSet(true);
      setSaved(t('Saved. Apps without a number are hidden at checkout.', 'تم الحفظ. التطبيقات بدون رقم لا تظهر عند الدفع.'));
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to save.', 'تعذّر الحفظ.')));
    } finally {
      setBusy(false);
    }
  }

  async function clearAll() {
    if (busy || !window.confirm(t('Use one number (the destination above) for every app again?', 'العودة لاستخدام رقم واحد (الوجهة أعلاه) لكل التطبيقات؟'))) return;
    setBusy(true); setError(null); setSaved(null);
    try {
      await clearBusinessConfigValue(KEY);
      setIsSet(false); setValues({});
      setSaved(t('Cleared: every app uses the destination number.', 'تم المسح: كل التطبيقات تستخدم رقم الوجهة.'));
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to clear.', 'تعذّر المسح.')));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <p className="text-sm text-gray-500">{t('Loading...', 'جارٍ التحميل...')}</p>;
  return (
    <form onSubmit={save} className="space-y-2" data-testid="transfer-app-numbers">
      <p className="text-xs text-gray-500">
        {isSet
          ? t('Each app shows its own number to the customer. An app left blank is not offered at checkout.', 'يرى العميل رقم كل تطبيق. التطبيق المتروك فارغًا لا يظهر عند الدفع.')
          : t('Not set yet: every app shows the destination number above. Once you save here, an app left blank is hidden at checkout.', 'غير محدد بعد: كل التطبيقات تعرض رقم الوجهة أعلاه. بعد الحفظ هنا، التطبيق المتروك فارغًا لا يظهر عند الدفع.')}
      </p>
      {WALLET_CODES.map((code) => (
        <label key={code} className="flex items-center gap-2 text-sm">
          <span className="w-32 shrink-0 font-medium">{walletWords(code, t)}</span>
          <input
            value={values[code] ?? ''}
            onChange={(e) => { setValues((v) => ({ ...v, [code]: e.target.value })); setSaved(null); }}
            dir="ltr"
            inputMode="tel"
            placeholder="01xxxxxxxxx"
            data-testid={`transfer-number-${code}`}
            className="w-full max-w-xs rounded-lg border px-2 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30"
          />
        </label>
      ))}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {saved && <p className="text-sm text-green-700">{saved}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className="rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark">{busy ? t('Saving...', 'جارٍ الحفظ...') : t('Save numbers', 'حفظ الأرقام')}</button>
        {isSet && <button type="button" onClick={clearAll} disabled={busy} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">{t('Use one number for all', 'رقم واحد للجميع')}</button>}
      </div>
    </form>
  );
}

/**
 * Customer Authentication Modes (master implementation) + M3a
 * (Launch-Readiness Gap Audit, G-28) Operational Configuration section.
 * Reuses the existing generic GET/PUT admin/business-config/:key
 * endpoints and MANAGE_BUSINESS_CONFIG permission throughout (enforced
 * server-side; a 403 here shows as a plain error, never bypassed).
 */
export default function SettingsPage() {
  const { t: tl } = useLang();
  const [otpEnabled, setOtpEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function load() {
    setError(null);
    try {
      const value = await getBusinessConfigValue<boolean>(CUSTOMER_OTP_ENABLED_KEY);
      // Matches the backend's own default: unset (null) means OTP mode (true).
      setOtpEnabled(value ?? true);
    } catch (err: any) {
      setError(apiErrorMessage(err, tl("Failed to load setting.", "تعذّر تحميل الإعداد.")));
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleToggle() {
    if (otpEnabled === null || isSaving) return;
    const next = !otpEnabled;
    if (!next) {
      // Lightweight confirmation before switching OFF — window.confirm,
      // matching this Dashboard's existing convention (no new
      // confirmation-dialog infrastructure introduced).
      const confirmed = window.confirm(
        tl('Turn OFF phone verification by OTP? New customers will still register and sign in with Phone + Password, but they will not be asked to verify their phone number with a code until this is turned back on. Existing accounts and sessions are not affected.', 'هل تريد إيقاف التحقق من الهاتف برمز لمرة واحدة؟ سيستمر العملاء الجدد في التسجيل والدخول برقم الهاتف وكلمة المرور، لكن لن يُطلب منهم تأكيد الرقم برمز حتى إعادة التفعيل. لن تتأثر الحسابات أو الجلسات الحالية.'),
      );
      if (!confirmed) return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await setBusinessConfigValue(CUSTOMER_OTP_ENABLED_KEY, next, 'Controls first-time phone verification by OTP during customer registration. It never changes sign-in: customers always sign in with phone + password.');
      setOtpEnabled(next);
    } catch (err: any) {
      setError(apiErrorMessage(err, tl("Failed to update setting.", "تعذّر تحديث الإعداد.")));
    } finally {
      setIsSaving(false);
    }
  }

  // UAT 2026-11-29: the settings grouped by topic, one card per group, each with a short explanation and a link in the bar on top.
  const fieldsOf = (group: SettingsGroup) => CONFIG_FIELDS.filter((f) => GROUP_OF[f.key] === group);
  const groupCard = (group: SettingsGroup, children?: React.ReactNode) => {
    const g = GROUPS.find((x) => x.id === group)!;
    return (
      <div id={`sec-${group}`} className="mt-6 scroll-mt-16 rounded-xl border bg-white p-4 border-gray-200 shadow-sm" data-testid={`settings-group-${group}`}>
        <h2 className="text-lg font-semibold">{tl(g.en, g.ar)}</h2>
        <p className="mt-1 text-xs text-gray-500">{tl(g.helpEn, g.helpAr)}</p>
        {children}
        {fieldsOf(group).length > 0 && (
          <div className="mt-2">
            {fieldsOf(group).map((field) => (
              <ConfigRow key={field.key} field={field} />
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-6xl">
      <div className="min-w-0"><h1 className="text-xl font-semibold text-gray-900 sm:text-2xl">{tl('Settings', 'الإعدادات')}</h1><p className="mt-1 max-w-3xl text-sm text-gray-500">{tl('Platform-wide settings, grouped by topic. A change applies immediately to every customer, store and driver. Blank means no stored value; each setting says its default.', 'إعدادات على مستوى المنصة مقسّمة حسب الموضوع. يسري أي تغيير فورًا على كل العملاء والمتاجر والمندوبين. الحقل الفارغ يعني عدم وجود قيمة محفوظة، وكل إعداد يوضح قيمته الافتراضية.')}</p></div>

      <nav aria-label={tl('Settings sections', 'أقسام الإعدادات')} className="sticky top-0 z-10 -mx-1 mt-4 flex flex-wrap gap-2 bg-gray-50/95 px-1 py-2 backdrop-blur" data-testid="settings-nav">
        {GROUPS.map((g) => (
          <a key={g.id} href={`#sec-${g.id}`} className="inline-flex min-h-[40px] shrink-0 items-center rounded-full border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">{tl(g.en, g.ar)}</a>
        ))}
      </nav>

      {groupCard('customers', <div className="mt-3">
      <div className="rounded-xl border bg-white p-4 border-gray-200 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium">{tl('Customer Authentication — OTP', 'التحقق من هاتف العميل برمز لمرة واحدة')}</p>
            <p className="mt-1 text-sm text-gray-500">
              {tl('OTP is used only for first-time phone verification during registration. Sign-in always uses phone + password.', 'يُستخدم رمز التحقق لمرة واحدة لتأكيد رقم الهاتف عند التسجيل أول مرة فقط. تسجيل الدخول دائمًا برقم الهاتف وكلمة المرور.')}
            </p>
            {otpEnabled === true && (
              <p className="mt-1 text-sm text-gray-500">{tl('ON: new customers verify their phone number with a code.', 'مفعّل: يُطلب من العملاء الجدد تأكيد رقم الهاتف برمز.')}</p>
            )}
            {otpEnabled === false && (
              <p className="mt-1 text-sm text-gray-500">
                {tl('OFF: new customers register with phone + password without a code; the number remains unverified until verification is enabled and completed.', 'متوقف: يسجل العملاء الجدد برقم الهاتف وكلمة المرور دون رمز؛ ويظل الرقم غير مؤكد إلى أن يُعاد تفعيل التحقق ويُستكمل.')}
              </p>
            )}
          </div>
          {otpEnabled !== null && (
            <button
              onClick={handleToggle}
              disabled={isSaving}
              className={`min-h-[44px] rounded-lg px-5 py-2 text-sm font-medium text-white disabled:opacity-50 ${
                otpEnabled ? 'bg-hatly-orange' : 'bg-gray-500'
              }`}
            >
              {isSaving ? tl('Saving...', 'جارٍ الحفظ...') : otpEnabled ? tl('ON', 'مفعّل') : tl('OFF', 'متوقف')}
            </button>
          )}
        </div>
        {error && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}{' '}
            <button onClick={load} className="underline">
              {tl("Retry", "إعادة المحاولة")}
            </button>
          </div>
        )}
        {otpEnabled === null && !error && <p className="mt-3 text-sm text-gray-500">{tl("Loading...", "جارٍ التحميل...")}</p>}
      </div>
      </div>)}
      {groupCard('orders')}
      {groupCard('fees', <><FeeFormulaBox /><AddressCheckBox /></>)}
      <div className="scroll-mt-16"><RouteDefaultsCard /></div>
      {groupCard('dispatch')}
      {groupCard('driverMoney')}
      {groupCard('payments', <div className="mt-3 space-y-6">
        <div>
          <h3 className="font-semibold">{tl('Manual Transfer Destination', 'وجهة التحويل اليدوي')}</h3>
          <p className="mt-1 text-xs text-gray-500">{tl('Manual transfer requires a configured destination and customer support number.', 'يتطلب التحويل اليدوي تحديد وجهة التحويل ورقم خدمة العملاء.')}</p>
          <div className="mt-2"><ManualTransferDestinationForm /></div>
        </div>
        <div>
          <h3 className="font-semibold">{tl('Hatly number per transfer app', 'رقم هاتلي لكل تطبيق تحويل')}</h3>
          <div className="mt-2"><TransferAppNumbersForm /></div>
        </div>
      </div>)}
    </div>
  );
}
