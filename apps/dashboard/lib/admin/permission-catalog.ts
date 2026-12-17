/**
 * Every admin permission in plain words, grouped the way the work is organised (PD-028 permissions review, 2026-12-09).
 * The code (e.g. MANAGE_OFFERS) stays the key the server checks; screens show the name and description instead.
 * lib/admin/permission-catalog.test.mts checks this list against the server's own list, so a new permission cannot ship unnamed.
 */
export type Words = [en: string, ar: string];

export interface PermissionInfo {
  code: string;
  name: Words;
  description: Words;
}

export interface PermissionGroup {
  key: string;
  title: Words;
  items: PermissionInfo[];
}

const p = (code: string, name: Words, description: Words): PermissionInfo => ({ code, name, description });

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    key: 'orders',
    title: ['Orders and operations', 'الطلبات والتشغيل'],
    items: [
      p('VIEW_ORDERS', ['See orders', 'عرض الطلبات'], ['Open the orders list, the order page and the Operations board.', 'فتح قائمة الطلبات وصفحة الطلب ولوحة التشغيل.']),
      p('MANAGE_ORDER_FULFILMENT', ['Run orders', 'تشغيل الطلبات'], ['Move orders along, act for a store, cancel, and handle missing items.', 'تحريك الطلبات وتنفيذ خطوات نيابة عن المتجر والإلغاء ومعالجة الأصناف الناقصة.']),
      p('ASSIGN_REASSIGN_ORDERS', ['Assign drivers', 'تعيين المندوبين'], ['Give an order to a driver or move it to another driver.', 'إسناد طلب لمندوب أو نقله لمندوب آخر.']),
      p('OVERRIDE_DISPATCH', ['Override dispatch', 'تجاوز التوزيع الآلي'], ['Go past the automatic dispatch rules and change a driver\'s order capacity.', 'تجاوز قواعد التوزيع الآلي وتغيير عدد الطلبات المسموح للمندوب.']),
      p('MANAGE_ORDER_ISSUES', ['Handle order problems', 'معالجة مشاكل الطلبات'], ['Failed deliveries, refunds to send, customer complaints on an order, and accepting or declining a price for the customer.', 'التوصيلات الفاشلة والمبالغ المستردة وشكاوى العملاء على الطلب، والموافقة على السعر أو رفضه نيابة عن العميل.']),
      p('MANAGE_EXTERNAL_ORDERS', ['External and direct orders', 'الطلبات الخارجية والمباشرة'], ['Create, edit and cancel External orders (a store needs a driver) and Direct orders (a customer ordered by phone or WhatsApp).', 'إنشاء وتعديل وإلغاء الطلبات الخارجية (متجر يحتاج مندوبًا) والطلبات المباشرة (عميل طلب بالهاتف أو واتساب).']),
      p('CORRECT_ORDER_ADDRESS', ['Correct order address', 'تصحيح عنوان الطلب'], ['Correct the delivery neighborhood / address of an order before pickup. The delivery fee and its deal are recalculated; the customer accepts or is told, following the price acceptance switch.', 'تصحيح منطقة / عنوان التوصيل لطلب قبل استلامه. تُعاد حساب رسوم التوصيل والعرض، ويوافق العميل أو يُبلَّغ حسب مفتاح موافقة السعر.']),
      p('VERIFY_MANUAL_PAYMENTS', ['Check transfers', 'التحقق من التحويلات'], ['Accept or reject the customer\'s bank or wallet transfer.', 'قبول أو رفض تحويل العميل البنكي أو عبر المحفظة.']),
      p('ORDERS_EXPORT', ['Export orders', 'تصدير الطلبات'], ['Download order lists as a spreadsheet.', 'تنزيل قوائم الطلبات كملف جدول.']),
    ],
  },
  {
    key: 'drivers',
    title: ['Drivers', 'المندوبون'],
    items: [
      p('FLEET_VIEW', ['See drivers', 'عرض المندوبين'], ['Driver lists, who is online, shifts and the drivers-today page.', 'قوائم المندوبين ومن متصل والورديات وصفحة مندوبي اليوم.']),
      p('MANAGE_DRIVERS', ['Manage drivers', 'إدارة المندوبين'], ['Add and edit drivers, reset their passwords, set their zone.', 'إضافة المندوبين وتعديلهم وإعادة تعيين كلمة المرور وتحديد المنطقة.']),
      p('CHANGE_DRIVER_ONLINE_STATUS', ['Switch drivers on or off', 'تشغيل وإيقاف المندوبين'], ['Put a driver online or offline for them.', 'جعل المندوب متصلًا أو غير متصل نيابة عنه.']),
      p('MANAGE_VEHICLE_TYPES', ['Vehicle types', 'أنواع المركبات'], ['Add and edit vehicle types and how many orders each carries.', 'إضافة أنواع المركبات وتعديلها وعدد الطلبات لكل نوع.']),
      p('FLEET_EXPORT', ['Export drivers', 'تصدير المندوبين'], ['Download driver lists and driver reports.', 'تنزيل قوائم المندوبين وتقاريرهم.']),
    ],
  },
  {
    key: 'stores',
    title: ['Stores and menus', 'المتاجر والمنيو'],
    items: [
      p('VENDORS_VIEW', ['See stores', 'عرض المتاجر'], ['Store and branch pages, read only.', 'صفحات المتاجر والفروع للعرض فقط.']),
      p('MANAGE_VENDORS', ['Manage stores', 'إدارة المتاجر'], ['Add and edit stores and branches, hours, phones and location.', 'إضافة المتاجر والفروع وتعديلها والمواعيد والهواتف والموقع.']),
      p('MANAGE_VENDOR_STAFF', ['Store staff accounts', 'حسابات موظفي المتاجر'], ['Create store staff accounts and reset their passwords.', 'إنشاء حسابات موظفي المتاجر وإعادة تعيين كلمات المرور.']),
      p('OPEN_CLOSE_VENDOR_BRANCHES', ['Open or close branches', 'فتح وإغلاق الفروع'], ['Close a branch now or plan a closure, and reopen it.', 'إغلاق فرع الآن أو جدولة إغلاق وإعادة فتحه.']),
      p('CATALOG_VIEW', ['See menus', 'عرض المنيو'], ['Products, categories and choices, read only.', 'المنتجات والفئات والاختيارات للعرض فقط.']),
      p('MANAGE_CATALOG', ['Manage menus', 'إدارة المنيو'], ['Add and edit products, photos, choices and menu imports; approve store changes.', 'إضافة المنتجات وتعديلها والصور والاختيارات واستيراد المنيو واعتماد تغييرات المتاجر.']),
      p('CATALOG_EXPORT', ['Export menus', 'تصدير المنيو'], ['Download menus as a spreadsheet.', 'تنزيل المنيو كملف جدول.']),
      p('MANAGE_MARKETPLACE_SECTORS', ['Sectors', 'القطاعات'], ['Add, edit and order the sectors customers browse.', 'إضافة القطاعات التي يتصفحها العملاء وتعديلها وترتيبها.']),
      p('MANAGE_SERVICE_AREAS', ['Zones and cities', 'المناطق والمدن'], ['Delivery zones, their outlines and the cities served.', 'مناطق التوصيل وحدودها والمدن المخدومة.']),
      p('MODERATE_REVIEWS', ['Moderate reviews', 'مراجعة التقييمات'], ['Hide or restore customer reviews.', 'إخفاء تقييمات العملاء أو إعادتها.']),
    ],
  },
  {
    key: 'customers',
    title: ['Customers', 'العملاء'],
    items: [
      p('VIEW_CUSTOMERS', ['See customers', 'عرض العملاء'], ['Customer list and customer page (names and phones stay hidden without the next permission).', 'قائمة العملاء وصفحة العميل (الأسماء والهواتف مخفية بدون الصلاحية التالية).']),
      p('VIEW_CUSTOMER_PII', ['See customer contact details', 'عرض بيانات تواصل العملاء'], ['Show customers\' full names, phone numbers and addresses.', 'إظهار أسماء العملاء الكاملة وأرقام الهواتف والعناوين.']),
      p('MANAGE_CUSTOMERS', ['Manage customers', 'إدارة العملاء'], ['Notes, block or unblock, reset password, verify for vouchers.', 'الملاحظات والحظر وفكه وإعادة تعيين كلمة المرور والتحقق للقسائم.']),
      p('MANAGE_CUSTOMER_WALLET', ['Request wallet changes', 'طلب تعديل المحفظة'], ['Ask to add or take money from a customer\'s wallet.', 'طلب إضافة رصيد لمحفظة العميل أو خصمه.']),
      p('WALLET_ADJUST_APPROVE', ['Approve wallet changes', 'اعتماد تعديلات المحفظة'], ['Approve or reject wallet changes asked by others.', 'اعتماد أو رفض تعديلات المحفظة التي طلبها غيرك.']),
      p('CUSTOMERS_EXPORT', ['Export customers', 'تصدير العملاء'], ['Download customer lists.', 'تنزيل قوائم العملاء.']),
    ],
  },
  {
    key: 'marketing',
    title: ['Discounts and marketing', 'الخصومات والتسويق'],
    items: [
      p('MANAGE_OFFERS', ['Store offers', 'عروض المتاجر'], ['Create and run offers the store pays for; view all deals and codes; show the next voucher QR.', 'إنشاء وتشغيل العروض على حساب المتجر؛ عرض كل العروض والأكواد؛ إظهار رمز القسيمة التالي.']),
      p('MANAGE_HATLY_FUNDED_DISCOUNTS', ['Hatly-paid discounts', 'خصومات على حساب هاتلي'], ['Create, edit or switch on discounts Hatly pays (fully or shared): Hatly deals, codes, voucher batches.', 'إنشاء أو تعديل أو تشغيل الخصومات التي تدفعها هاتلي (كليًا أو بالمشاركة): عروض هاتلي والأكواد ودفعات القسائم.']),
      p('MANAGE_HOME_BANNERS', ['Home banners', 'لافتات الرئيسية'], ['The images customers see first on the Home screen.', 'الصور التي يراها العملاء أولًا في الشاشة الرئيسية.']),
      p('MARKETING_VIEW', ['See marketing', 'عرض التسويق'], ['Campaigns, broadcasts and their results, read only.', 'الحملات والرسائل الجماعية ونتائجها للعرض فقط.']),
      p('MANAGE_CAMPAIGNS', ['Prepare campaigns', 'إعداد الحملات'], ['Create and edit campaigns (they go live only once approved).', 'إنشاء الحملات وتعديلها (لا تبدأ إلا بعد الاعتماد).']),
      p('CAMPAIGN_APPROVE', ['Approve campaigns', 'اعتماد الحملات'], ['Approve or reject campaigns prepared by others.', 'اعتماد أو رفض الحملات التي أعدها غيرك.']),
      p('MANAGE_BROADCASTS', ['Prepare broadcasts', 'إعداد الرسائل الجماعية'], ['Write notifications to groups of customers (sent once approved).', 'كتابة إشعارات لمجموعات من العملاء (تُرسل بعد الاعتماد).']),
      p('BROADCAST_APPROVE', ['Approve broadcasts', 'اعتماد الرسائل الجماعية'], ['Approve or reject broadcasts before they are sent.', 'اعتماد أو رفض الرسائل الجماعية قبل إرسالها.']),
      p('MARKETING_EXPORT', ['Export marketing', 'تصدير التسويق'], ['Download campaign and voucher results.', 'تنزيل نتائج الحملات والقسائم.']),
      p('MEDIA_VIEW', ['See the media library', 'عرض مكتبة الوسائط'], ['Browse uploaded photos.', 'تصفح الصور المرفوعة.']),
      p('MANAGE_MEDIA', ['Upload media', 'رفع الوسائط'], ['Upload and replace photos.', 'رفع الصور واستبدالها.']),
      p('MEDIA_DELETE', ['Delete media', 'حذف الوسائط'], ['Delete photos from the library.', 'حذف الصور من المكتبة.']),
    ],
  },
  {
    key: 'money',
    title: ['Money and settlements', 'الأموال والتسويات'],
    items: [
      p('VIEW_FINANCIALS', ['See money figures', 'عرض الأرقام المالية'], ['Amounts, the ledger and the money parts of reports and pages.', 'المبالغ والدفتر والأجزاء المالية في التقارير والصفحات.']),
      p('VIEW_VENDOR_FINANCIAL_REPORTS', ['Store money reports', 'التقارير المالية للمتاجر'], ['What each store earned and owes.', 'ما كسبه كل متجر وما عليه.']),
      p('CLOSE_VENDOR_SETTLEMENTS', ['Close store settlements', 'تقفيل تسويات المتاجر'], ['Close a store\'s settlement period.', 'تقفيل فترة تسوية المتجر.']),
      p('VIEW_DRIVER_SETTLEMENTS', ['See driver settlements', 'عرض تسويات المندوبين'], ['What each driver collected, earned and owes.', 'ما حصّله كل مندوب وما كسبه وما عليه.']),
      p('CLOSE_DRIVER_SETTLEMENTS', ['Close driver settlements', 'تقفيل تسويات المندوبين'], ['Close a driver\'s day or period and record the cash handed in.', 'تقفيل يوم أو فترة المندوب وتسجيل النقدية المسلّمة.']),
      p('ADJUST_DRIVER_FINANCES', ['Adjust driver money', 'تعديل مستحقات المندوبين'], ['Add corrections to a driver\'s settlement.', 'إضافة تصحيحات على تسوية المندوب.']),
      p('MANAGE_SETTLEMENT_PAYMENTS', ['Record settlement payments', 'تسجيل دفعات التسوية'], ['Record money paid to or received from stores and drivers.', 'تسجيل المبالغ المدفوعة للمتاجر والمندوبين أو المستلمة منهم.']),
      p('APPROVE_SETTLEMENT_OVERPAYMENT', ['Approve overpayments', 'اعتماد الدفع الزائد'], ['Allow a payment larger than what is owed.', 'السماح بدفعة أكبر من المستحق.']),
      p('MANAGE_EMPLOYEE_LOANS', ['Loans and cash floats', 'السلف والعُهد'], ['Give and settle employee loans and driver cash floats.', 'صرف وتسوية سلف الموظفين وعُهد المندوبين.']),
      p('FINANCE_EXPORT', ['Export money', 'تصدير الماليات'], ['Download financial reports and the ledger.', 'تنزيل التقارير المالية والدفتر.']),
    ],
  },
  {
    key: 'pricing',
    title: ['Prices and settings', 'الأسعار والإعدادات'],
    items: [
      p('MANAGE_VENDOR_COMMISSION', ['Store commission', 'عمولة المتاجر'], ['Set each store\'s commission and how it accepts orders.', 'تحديد عمولة كل متجر وطريقة قبوله للطلبات.']),
      p('MANAGE_DRIVER_COMMISSION', ['Driver commission', 'عمولة المندوبين'], ['Set what drivers earn per order.', 'تحديد ما يكسبه المندوب عن كل طلب.']),
      p('MANAGE_DELIVERY_FEE_MULTIPLIER', ['Delivery fees', 'رسوم التوصيل'], ['Set zone delivery fees and distance rates.', 'تحديد رسوم التوصيل للمناطق وأسعار المسافة.']),
      p('MANAGE_HATLY_SERVICE_PRICING', ['Hatly and Wasaly pricing', 'تسعير هاتلي ووصّلي'], ['Service prices, and entering the price of a Hatly / Wasaly request.', 'أسعار الخدمة وإدخال سعر طلب هاتلي / وصّلي.']),
      p('MANAGE_BUSINESS_CONFIG', ['Business settings', 'إعدادات العمل'], ['Order limits, timings, payment methods and other system-wide settings.', 'حدود الطلبات والتوقيتات وطرق الدفع وباقي الإعدادات العامة.']),
      p('CONFIG_VIEW', ['See settings', 'عرض الإعدادات'], ['Read the business settings without changing them.', 'قراءة إعدادات العمل دون تعديلها.']),
    ],
  },
  {
    key: 'reports',
    title: ['Reports, audit and system', 'التقارير والتدقيق والنظام'],
    items: [
      p('VIEW_REPORTS', ['See reports', 'عرض التقارير'], ['Open reports and the executive dashboard.', 'فتح التقارير ولوحة المؤشرات.']),
      p('REPORTS_EXPORT', ['Export reports', 'تصدير التقارير'], ['Download reports.', 'تنزيل التقارير.']),
      p('VIEW_AUDIT_LOG', ['See the audit log', 'عرض سجل التدقيق'], ['Who did what and when, across the admin panel.', 'من فعل ماذا ومتى في لوحة الإدارة.']),
      p('AUDIT_EXPORT', ['Export the audit log', 'تصدير سجل التدقيق'], ['Download the audit log.', 'تنزيل سجل التدقيق.']),
      p('VIEW_SYSTEM_HEALTH', ['System health', 'حالة النظام'], ['See whether the system and its background jobs are running well.', 'معرفة هل يعمل النظام ومهامه الخلفية جيدًا.']),
      p('MANAGE_SYSTEM_JOBS', ['Run system jobs', 'تشغيل مهام النظام'], ['Start, pause or retry background jobs.', 'تشغيل المهام الخلفية أو إيقافها أو إعادة محاولتها.']),
    ],
  },
  {
    key: 'staff',
    title: ['Staff and records', 'الموظفون والسجلات'],
    items: [
      p('MANAGE_STAFF_ACCOUNTS', ['Staff accounts', 'حسابات الموظفين'], ['Create staff below your level and give them permissions you hold.', 'إنشاء موظفين بمستوى أقل منك ومنحهم صلاحيات تملكها.']),
      p('DELETE_RECORDS', ['Delete records', 'حذف السجلات'], ['Delete stores, products, banners and similar records (on top of the edit permission).', 'حذف المتاجر والمنتجات واللافتات ونحوها (إضافة إلى صلاحية التعديل).']),
      p('VIEW_OWN_PERFORMANCE', ['My performance', 'أدائي'], ['See your own hours against your shift schedule, response to alerts and actions.', 'رؤية ساعاتك مقارنة بجدول ورديتك، واستجابتك للتنبيهات، وإجراءاتك.']),
      p('VIEW_TEAM_PERFORMANCE', ['Team performance', 'أداء الفريق'], ['See who is online and on shift, and the performance of staff below your level and of drivers.', 'رؤية من متصل ومن في ورديته، وأداء الموظفين الأقل منك مستوى والسائقين.']),
      p('MANAGE_STAFF_SCHEDULES', ['Staff schedules and targets', 'جداول الورديات والأهداف'], ['Set the weekly shift schedule of staff below your level, and the performance targets.', 'تحديد جدول الورديات الأسبوعي للموظفين الأقل منك مستوى، وأهداف الأداء.']),
    ],
  },
];

const BY_CODE = new Map(PERMISSION_GROUPS.flatMap((g) => g.items).map((i) => [i.code, i]));

/** The plain name of a permission; an unknown code is shown as written. */
export function permissionInfo(code: string): PermissionInfo {
  return BY_CODE.get(code) ?? { code, name: [code, code], description: ['', ''] };
}

/** The given codes grouped for display, in catalogue order; codes the catalogue does not know go in a last "Other" group. */
export function groupPermissions(codes: readonly string[]): PermissionGroup[] {
  const wanted = new Set(codes);
  const groups = PERMISSION_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => wanted.has(i.code)) })).filter((g) => g.items.length > 0);
  const unknown = codes.filter((c) => !BY_CODE.has(c));
  if (unknown.length > 0) groups.push({ key: 'other', title: ['Other', 'أخرى'], items: unknown.map(permissionInfo) });
  return groups;
}
