# G — مقترح «مركز المساعدة» في لوحة الإدارة (المرحلة الخامسة)

> **مقترح بس — مفيش أي تعديل اتعمل على التطبيق.** التنفيذ محتاج موافقة صريحة، ويمشي في دورة التطوير العادية (فرع iteration ← QA ← قبول ← إنتاج).

## 1. الهدف

الموظف يلاقي الإجراء الصح **من جوه الشاشة اللي هو فيها**، في ثواني، بالعربي أو الإنجليزي، وينسخ الكلام الجاهز بضغطة.

## 2. التوصية: نبدأ صغير ورخيص (مرحلتين)

| | المرحلة 1 — «المحتوى من الريبو» (موصى بيها) | المرحلة 2 — «محرر داخل اللوحة» (بعدين لو احتجنا) |
|---|---|---|
| مصدر المحتوى | ملفات Markdown دي نفسها (`docs/operations-kb/`) بتتحوّل لـ JSON وقت الـ build | جداول في قاعدة البيانات + شاشة تحرير |
| مين يعدّل | المحتوى بيتعدّل في Git (PR) — مراجعة ونسخ محفوظة أوتوماتيك | الأدمن من اللوحة مع موافقة |
| تكلفة التشغيل | **صفر** (ملفات ثابتة جوه الداشبورد، مفيش جداول، مفيش API جديد) | تخزين بسيط في نفس قاعدة البيانات |
| سجل النسخ | تاريخ Git | جدول versions |
| المخاطرة | قليلة جداً — قراءة بس | متوسطة (صلاحيات تحرير، XSS في المحتوى) |
| الحجم التقديري | 4–6 أيام شغل | 8–12 يوم إضافي |

**ليه المرحلة 1 الأول؟** المحتوى لسه بيتعتمد وهيتغيّر كتير؛ Git بيدّينا مراجعة وتاريخ مجاناً؛ مفيش migration ولا API ولا مخاطرة على الإنتاج. لو الإدارة عايزة تعدّل من غير مطوّر، ننتقل للمرحلة 2.

## 3. المعمارية — المرحلة 1

```mermaid
flowchart LR
    MD[docs/operations-kb/*.md] -->|build_index.py --json| J[apps/dashboard/public/kb/kb.ar.json<br/>+ kb.en.json لاحقاً]
    J --> H[صفحة /help-center<br/>بحث + أقسام + صفحة سيناريو]
    J --> C[مكوّن ContextualHelp<br/>في صفحة الطلب والتنبيهات]
    H --> CP[زرار نسخ لكل كلام]
```

- **التحويل:** نفس سكربت `build_index.py` (اللي بيولّد B و C) يطلّع كمان `kb.json`: لكل سيناريو `{id, title, category, status, keywords[], sections{trigger, verification[], steps[], rules[], scripts[{id, audience, variant, text}], tree[], escalation, restrictions, closure, related[], source}, updatedAt}`.
- **الصفحة:** `apps/dashboard/app/(admin)/help-center/page.tsx` + `[id]/page.tsx`؛ بحث محلي في المتصفح (المحتوى ~100 سيناريو، أقل من 500KB — مش محتاجين محرك بحث).
- **العربي/الإنجليزي:** نفس نظام `useLang()` الموجود؛ المحتوى الإنجليزي ملف تاني بنفس الـ IDs (الترجمة شغل منفصل).
- **الصلاحيات:** القراءة لأي موظف دخل اللوحة؛ سيناريوهات FIN تظهر بس لمن معاه صلاحيات مالية (فلترة بالـ category على الواجهة — المحتوى مش سري، فده للتنظيم مش للأمان).
- **الموبايل:** نفس تصميم اللوحة الـ responsive؛ الكلام في كروت بزرار «نسخ».

## 4. الروابط السياقية (أهم جزء)

جدول ربط ثابت في الكود (`lib/kb/context-map.ts`):

| المكان في اللوحة | الشرط | الرابط |
|---|---|---|
| صفحة الطلب | Payment = UNDER_REVIEW | PAY-03 مراجعة التحويلات |
| صفحة الطلب | Payment = PENDING + MANUAL_TRANSFER | PAY-02 |
| صفحة الطلب | Payment = REJECTED | PAY-04 |
| صفحة الطلب | Order = FAILED_DELIVERY | DLV-12 فشل التوصيل |
| صفحة الطلب | Order = CANCELLED + فيه استرداد مسجّل | REF-08 |
| صفحة الطلب | فيه جزء CANCELLED والطلب شغّال | ORD-05 |
| صفحة الطلب | منتج من غير سعر ولسه ماتأكدش | SPC-05 |
| صفحة الطلب | فيه منتج بالوزن | SPC-01 |
| صفحة الطلب | Pickup | ORD-10 |
| التنبيهات | ACCEPTANCE_OVERDUE | ORD-11 |
| التنبيهات | PREPARATION_LATE | ORD-08 |
| التنبيهات | NO_DRIVER / NO_ELIGIBLE_DRIVER | DLV-02 |
| التنبيهات | DRIVER_ACK_OVERDUE / DRIVER_NOT_RESPONDING | DLV-03 |
| التنبيهات | DRIVER_OFFLINE | DLV-13 |
| التنبيهات | OPS_TRANSFER_TO_VERIFY | PAY-03 |
| التنبيهات | OPS_CANCELLED_AFTER_ASSIGNMENT | REF-04 |
| الاستثناءات | ITEM_UNAVAILABLE / VENDOR_NO_RESPONSE / DELAYED_PREPARATION / PAYMENT_ISSUE | ORD-06 / ORD-11 / ORD-08 / PAY-03 |
| التحويل اليدوي › طلبات الاسترداد | — | REF-08 |
| التوصيلات الفاشلة | — | DLV-12 |
| باقي النقد | — | FIN-09 |
| التقفيل / المندوبون اليوم | — | FIN-07 / FIN-08 |

الشكل: شريط صغير «📘 الإجراء: PAY-03 — مراجعة التحويلات ←» يفتح لوحة جانبية بالسيناريو من غير ما يسيب الصفحة.

## 5. المرحلة 2 (لو اتطلبت) — قاعدة البيانات والـ API

**الجداول (مقترح — يتراجع بـ schema-reviewer قبل أي تنفيذ):**

```text
kb_articles      id (PK, 'PAY-03'), category, status_tag, current_version_id, is_published, updated_at, updated_by
kb_versions      id, article_id (FK), lang ('ar'|'en'), body_json (jsonb), change_note, created_at, created_by, approved_by, approved_at
kb_context_links id, article_id (FK), context_type ('order_status'|'payment_status'|'alert'|'page'), context_value, UNIQUE(context_type, context_value, article_id)
```
- الحذف ممنوع؛ النسخ append-only (زي سياسة الدفاتر).
- صلاحيتين جداد: `VIEW_KNOWLEDGE_BASE` (لكل الموظفين) و`MANAGE_KNOWLEDGE_BASE` (تحرير)، والنشر بموافقة شخص تاني (نفس فكرة الـ four-eyes في المحفظة).

**الـ API:**
```text
GET  admin/kb/articles?q=&category=      (VIEW_KNOWLEDGE_BASE)
GET  admin/kb/articles/:id?lang=ar
GET  admin/kb/context?type=payment_status&value=UNDER_REVIEW
POST admin/kb/articles/:id/versions       (MANAGE_KNOWLEDGE_BASE)  — مسودة
POST admin/kb/versions/:id/approve        (MANAGE_KNOWLEDGE_BASE, شخص غير الكاتب)
```
- المحتوى يتخزن JSON مُهيكل مش HTML (يقفل باب XSS)، والعرض بمكوّنات React.
- البحث: `ILIKE` على العنوان والكلمات يكفي للحجم ده؛ لو كبر: Postgres full-text.

## 6. تقدير الحجم

| البند | المرحلة 1 | المرحلة 2 |
|---|---|---|
| تحويل Markdown → JSON + اختبار | 1 يوم | — |
| صفحة مركز المساعدة (بحث، أقسام، سيناريو، نسخ) | 1.5–2 يوم | — |
| الروابط السياقية (صفحة الطلب، التنبيهات، الاستثناءات، الصفحات المالية) | 1–1.5 يوم | — |
| مراجعة عربي/إنجليزي + RTL | 0.5 يوم | 0.5 يوم |
| ترجمة المحتوى للإنجليزي | 2–3 أيام (منفصل) | — |
| الجداول + migration + API + صلاحيات | — | 3–4 أيام |
| محرر + سجل نسخ + موافقة | — | 4–6 أيام |
| QA + اختبارات e2e | 0.5–1 يوم | 1–2 يوم |
| **الإجمالي** | **4–6 أيام** (+ ترجمة) | **8–12 يوم إضافي** |

**التكلفة الشهرية:** المرحلة 1 = صفر (ملفات ثابتة). المرحلة 2 = لا تُذكر (بضع صفوف في نفس قاعدة البيانات). مفيش خدمة خارجية.

## 7. المخاطر

- **محتوى قديم:** لو الكود اتغيّر والدليل لأ ← نضيف خطوة في نهاية كل iteration: «هل التغيير ده محتاج تحديث للدليل؟» (في قالب الـ PR).
- **سياسات مش معتمدة بتتقري كأنها معتمدة:** العلامات (📝 ⛔) لازم تظهر بوضوح في الواجهة بألوان مختلفة.
- **اللوحة لازم تفضل شغالة لو ملف الـ JSON مش موجود:** الروابط السياقية تختفي بس.

## 8. المطلوب من الإدارة

1. اعتماد المحتوى (خصوصاً سجل F).
2. الموافقة على المرحلة 1 (4–6 أيام).
3. هل الإنجليزي مطلوب من الأول؟
