# A — دليل التشغيل الرئيسي (Master Operations Playbook)

> ابدأ من [README](README.md) (العلامات، الأدوار، القواميس، القواعد الذهبية). للبحث السريع: [B — الفهرس](B_QUICK_INDEX.md).

## الأقسام

| القسم | الملف | السيناريوهات |
|---|---|---|
| ORD — إدارة الطلبات | [A1_ORD_ORDERS.md](A1_ORD_ORDERS.md) | ORD-01 … ORD-19 |
| SPC — الطلبات الخاصة والتسعير | [A2_SPC_SPECIAL_PRICING.md](A2_SPC_SPECIAL_PRICING.md) | SPC-01 … SPC-10 |
| PAY — المدفوعات والتحصيل | [A3_PAY_PAYMENTS.md](A3_PAY_PAYMENTS.md) | PAY-01 … PAY-15 |
| DLV — المندوبين والتوصيل | [A4_DLV_DELIVERY.md](A4_DLV_DELIVERY.md) | DLV-01 … DLV-15 |
| REF — الإلغاء والاسترداد | [A5_REF_REFUNDS.md](A5_REF_REFUNDS.md) | REF-01 … REF-12 |
| PRM — العروض والخصومات | [A6_PRM_PROMOTIONS.md](A6_PRM_PROMOTIONS.md) | PRM-01 … PRM-08 |
| CS — خدمة العملاء والشكاوى | [A7_CS_SUPPORT.md](A7_CS_SUPPORT.md) | CS-01 … CS-10 |
| FIN — العمليات المالية | [A8_FIN_FINANCE.md](A8_FIN_FINANCE.md) | FIN-01 … FIN-10 |

**الإجمالي: 99 سيناريو** — الـ 81 المطلوبين + 18 زيادة طلعت من مراجعة الكود:

| الزيادة | ليه اتضافت |
|---|---|
| ORD-11 المتجر مش بيرد | تنبيه ACCEPTANCE_OVERDUE واستثناء VENDOR_NO_RESPONSE موجودين |
| ORD-12 قائمة الاستثناءات | الشاشة الأساسية للحالات اللي محتاجة إنسان |
| ORD-13 إجراء نيابة عن المتجر | مسار موجود ومتسجّل بعلامة خاصة |
| ORD-14 العميل ماجاش يستلم | حالة متكررة في الاستلام من الفرع |
| ORD-15 تأكيد الطلب مع المتجر على واتساب | زرار «إرسال للمتجر على واتساب» (سؤال الإدارة 10-12-2026) |
| ORD-16 طريقة القبول (تلقائي/المتجر/هاتلي) | إعداد لكل فرع (R12) |
| ORD-17 توصيل بس / استلام بس، والمواعيد | إعدادات الفرع |
| ORD-18 إعدادات الفرع ناقصة | تليفون، وقت تجهيز، عمولة |
| ORD-19 متجر عنده مندوبين | إعداد متسجّل بس (PD-022) |
| SPC-09 الوزن برا الحدود | WEIGHT_OUTSIDE_MARGIN |
| SPC-10 إلغاء هاتلي بعد الشراء | قاعدة منع في الكود |
| PAY-14 مهلة مراجعة التحويل | R21 (معتمد على إعداد) |
| PAY-15 PAY_AT_DELIVERY القديم | بيظهر في التقفيل |
| DLV-13 المندوب offline / الوردية | تنبيه DRIVER_OFFLINE |
| DLV-14 حد الكاش | إعدادات DRIVER_CASH_* |
| DLV-15 الفكة للمحفظة | باقي النقد |
| FIN-09 مراجعة باقي النقد | شاشة موجودة |
| FIN-10 العهدة والسلف | شاشات موجودة |

## قالب كل سيناريو

| الحقل في الطلب | الاسم في الدليل |
|---|---|
| Reference ID / Scenario Title | العنوان `## PAY-03 · …` |
| Category | **القسم** |
| Trigger | **المُحفِّز** |
| Applicable Order Types | **أنواع الطلبات** |
| Verification | **✔️ التحقق** |
| System Actions | **🖥️ خطوات السيستم** |
| Business Rules | **📏 القواعد** (مع رقم BR من [الجرد](00_BUSINESS_RULES_INVENTORY.md)) |
| Customer / Store / Driver Script | **🗣️ الكلام** (عميل / متجر / مندوب / داخلي) |
| Decision Tree | **🌳 القرار** (+ رسومات في [D](D_DECISION_TREES.md)) |
| Restrictions | **⛔ ممنوع** |
| Closure Criteria | **✅ تتقفل لما** |
| Related Procedures | **🔗 مرتبط** |
| Source Reference | **📚 المصدر** |
