# BodyCast — продуктовий план виконання та мінімального рефакторингу

**Статус:** план у виконанні; Phase 1 readiness прийнята на `62c9c59e269a9e4dbf777c00a576bbb6981ebddd`; execution blocks виконуються за §4.
**Канонічний Master Plan та execution ledger:** вихідний Phase 1 baseline — `62c9c59e269a9e4dbf777c00a576bbb6981ebddd`; формальний Phase 1 independent PASS записаний у task-state `bodycast-architecture-execution-20261123-425129`. Поточний canonical code/evidence checkpoint — `7252a054c9d707f013da84bf563fa95d462affc4`; він включає H1 server pagination та audited batching of selected-page work-interval reads. Canonical `main` чиста й на 43 коміти попереду останнього перевіреного `origin/main` SHA `62c9c59`; зміни цього документу будуть наступним docs-only checkpoint. Точний-SHA CI не запускався, push не виконувався. Продуктовий план лишається єдиним canonical планом у main worktree; застаріла копія на `425129f` не є джерелом істини.
**Документ:** оновлюється наявний продуктовий план; окремий паралельний план не створюється.

## 1. Рішення й обмеження плану

Цей документ перетворює продуктові вимоги власника та поправку щодо 3D BodyMap на перевірювані блоки виконання. Послідовний прохід усіх стадій рефакторингу не планується: перед кожною продуктовою зміною виконується тільки той структурний крок, який безпосередньо знижує її ризик або відкриває потрібну точку тестування. Для кожного блоку приймання рефакторингу відокремлюється від приймання нової поведінки.

Поправка власника замінює початкову заборону редизайну BodyMap. Концепцію §2.2 власник схвалив 2026-12-02; після мінімального Stage 10A disposition і окремого feature baseline можна розпочати 10B design iteration. Власник окремо погоджує фінальний дизайн перед його остаточним прийманням/інтеграцією. Це не є дозволом змінювати анатомічні assets, taxonomy, фізіологічні формули чи аналітичні контракти заради візуальної подачі. Кожну таку зміну можна виконувати лише в окремому відповідному продуктовому блоці з власним обґрунтуванням.

**Поточні межі:** виконувати погоджені блоки за §4 у task-owned worktrees з targeted verification та незалежними аудитами. Не виконувати production DDL/backfill/replay/restore, activation/promotion чи deployment без окремої авторизації. Owner-approved B2 desktop/mobile concept та I1 InBody science approach записані нижче; окреме погодження фінального B2 visual design ще потрібне до остаточного приймання/інтеграції. HealthSync ingestion/personalization лишається поза scope.

### Позначення станів

- **CURRENT** — підтверджено кодом, даними репозиторію або точним станом Git.
- **APPROVED** — раніше затверджено власником у наданих вимогах або явно прийнято в Phase 1.
- **PROPOSED** — рекомендована майбутня поведінка чи дизайн; ще не реалізовано.
- **UNKNOWN** — бракує доказу або необхідне рішення власника. Гіпотеза не подається як дефект.

### Вихідні факти та межа достовірності

| Тема | Стан і evidence |
|---|---|
| Актуальний код | **CURRENT:** canonical local `main` code/evidence checkpoint `7252a05` contains the integrated product checkpoints, including the audited H1 selected-page work-interval batching. It is 43 commits ahead of last verified `origin/main` `62c9c59`; this document update is the next docs-only checkpoint. Exact-SHA CI/push remains pending. Product blocks remain PARTIAL where their own acceptance gates are still open. Product analysis of unchanged surfaces reuses accepted `62c9c59` characterization; each block records its own delta/checkpoint. |
| Task worktree | **CURRENT:** окреме застаріле дерево на 425129f, відстає на 314 комітів; уже містить dirty/untracked файли. Вони не є змінами цього плану і мають лишитися недоторканими. Перед майбутнім виконанням треба повторно перевірити власника worktree, актуальну гілку, SHA та path overlap. |
| Master Plan | **CURRENT:** canonical refactoring-master-plan.md з C:\Users\wowan\.codex\task-state\bodycast-architecture-execution-20261123-425129 звірений зі станом main 62c9c59. Застарілу незакомічену копію з попереднього worktree не використовувати як єдине джерело істини. |
| Execution ledger | **CURRENT:** execution-ledger.md з того самого canonical task-state прочитаний разом із Master Plan; він містить окремі Stage 1A–1E докази та checkpoint state. Локальні/неповні нотатки його не підміняють. |
| Phase 1 | **CURRENT / ACCEPTED:** Stage 1A–1E формально прийняті на exact SHA `62c9c59e269a9e4dbf777c00a576bbb6981ebddd` після cumulative independent PASS і закриття єдиного cleanup gate. Final reviewer: thread `01a2302a-f2f9-7713-a266-ef7b4cb6ab12`, turn `01a23590-76d2-7780-a293-1cc093da2631`, message `msg_0eda657da3aaad96016b0fc3936ddc87d295a3d9b604fc6d6f`; owner-facing acceptance: thread `01a2029e-ca9b-7970-8a18-5aa0a0f7d986`, turn `01a23589-f4ee-7620-afc1-f496088d8f0d`. Exact-SHA CI: 46808310801/46808310825; migration rehearsal 46809024032 / artifact 15571577646; worker handoff 46756777893 / artifact 15547736099. P0 is closed; reuse evidence without repeating accepted checks. |
| Stage 1B / current-main delta | **CURRENT:** Stage 1B accepted captures remain frozen at 725f6f6. Since then local main changed Training surfaces and the L1 BodyMap analytics domain module; BodyMap experience/scene/CSS/assets did not change. Reuse unchanged captures as characterization only. The B2 feature visual baseline must follow the final B1 analytics-panel/content disposition and must not overwrite frozen Stage 1B captures. |
| BodyMap baseline | **CURRENT:** наявні frozen screenshots для 1280 px та 390 px у `tests/fixtures/refactor-comparator/body-map-ui-baseline/bodymap/`. Це прийняті Stage 1B captures для відповідних поверхонь; вони не замінюють нові feature acceptance captures або реальну браузерну перевірку 360/390/768/1280 px. Суміжний QA runner змінився після accepted capture; перевірити лише його актуальні assertions перед overlapping UI роботою. |
| Production стан | **UNKNOWN:** кодовий аналіз не доводить першопричину повідомлень власника 26–29 листопада, runtime стану чи фактичних production даних. Для цих питань потрібні безпечні, дозволені власником production diagnostics; production DB не використовувати для тестування. |

P0 завершено: формальний Phase 1 cumulative PASS підтверджено в оригінальному audit thread і внесено до canonical ledger. Перед кожним наступним execution block повторно перевіряти актуальний SHA, ownership і path allowlist; прийняті Phase 1/Stage 1B докази повторно не виконувати без конкретної прогалини. Crosswalk нижче використовує канонічні назви й стадії Master Plan; статуси окремо позначають reuse, часткове застосування, відкладення та N/A.

## 2. Продуктова концепція 3D BodyMap

### 2.1 Аналіз поточного дизайну

**CURRENT:** маршрут /body-map показує великий client-компонент **src/components/body-map/body-map-experience.tsx**, що поєднує URL-backed стан, запити аналітики, контролі та Three.js/React Three Fiber сцену. Аналітична панель винесена у **body-map-training-analytics-panel.tsx** і має вкладені рівні огляду та деталей. «Вправи за період» зараз подані як стандартний details розділ.

Frozen screenshot на 1280 px показує читабельні дві колонки, але модель обрізана нижче viewport; багато окремих control buttons конкурують за увагу. На 390 px навігація займає значну частину висоти, viewport моделі низький та підрізає тіло, контролі переносяться в кілька рядків, а аналітика вимагає довгого прокручування; список вправ малопомітний. Це evidence поточної композиції, а не оцінка роботи пристрою.

**CURRENT:** `next.config.ts` задає `Cache-Control: public, max-age=31536000, immutable` для versioned GLB, а runtime asset URL додає SHA-256 з manifest; viewer використовує Drei `useGLTF` loader cache. Це конфігурація та in-memory loader behavior, не підтвердження фактичного browser/proxy cache hit у non-production preview; cold/warm response headers і transfer ще не виміряні. Основний GLB близько 23.4 MB, manifest близько 376 KB. Сцена вже використовує `frameloop="demand"`, graphics quality/DPR, fallback і runtime metrics. Отже, існують базові caching/optimization механізми; спочатку перевірити їхню фактичну поведінку, а не планувати Service Worker.

### 2.2 Схвалена концепція композиції

**APPROVED:** візуальна мова — Balanced Premium Health Analytics на наявних dark Training tokens із src/app/globals.css. BodyMap залишається 3D-first; зберігаються поточна модель, групи, taxonomy, bilateral selection, deep detail, camera/view navigation, URL-backed selection, аналітичні значення й 2D fallback.

**APPROVED CONCEPT — desktop (реалізацію перевірити на 1280 px):**

1. Верхній рівень сторінки залишає контекст, період і статус даних у спокійній ієрархії.
2. Основна зона має дві збалансовані області: широкий, повністю видимий viewport тіла та окремий інспектор аналітики. Висоту й кадрування моделі підлаштувати до доступного простору; не обрізати голову/кінцівки без явної дії користувача.
3. Керування переглядом згрупувати у компактну панель з короткими підписами/іконками та чіткими групами «Вигляд», «Шари», «Деталі». Не показувати всі рідко використовувані режими як рівноправні кнопки.
4. Інспектор спочатку показує поточний вибраний м'яз/групу, період, доступність і походження записів, помітний підсумок та caveats. Перехід від групи до підрегіону й назад має бути очевидним.
5. «Вправи за період» оформити як чітко видиму кнопку/розгортний розділ із виразним chevron, лічильником, focus state і зрозумілим affordance для кожного рядка вправи.

**APPROVED CONCEPT — mobile (360, 390 px):**

1. Коротка верхня панель; компактна навігація не відбирає висоту в моделі.
2. Модель одразу займає достатню висоту для повної фігури. Основні дії дотику і коротка підказка жестів — поруч із viewer; додаткові шари/деталі — у згрупованій панелі.
3. Після вибору інспектор переходить у послідовний нижній аналітичний блок або доступний bottom sheet без приховування сцени, збереження контексту вибраної сторони та коректною клавіатурою.
4. Кнопки мають touch target, контраст, фокус і accessible label; прокручування сторінки не захоплюється сценою випадково. Текст і дії локалізовані.

**APPROVED CONCEPT — взаємодія та підсвічування:**

- Поверхня моделі має чітко розрізняти hover/focus, поточний вибір і пов'язані анатомічні елементи, не підмінюючи taxonomy чи показник експозиції.
- Клік/дотик, клавіатурний список груп і панель деталей мають один узгоджений selection state; URL і Back/Forward продовжують відновлювати вибір.
- Двосторонній вибір залишається семантично тим самим; зміна дизайну підсвічує тільки наявні visual region IDs.
- На мобільному list alternative лишається доступною, якщо точний 3D hit target малий або WebGL недоступний.

**Інформаційна ієрархія:** спершу «що вибрано» і «які записи доступні», далі пряма експозиція/покриття та впевненість, після того — вправа/підходи й методичні пояснення. «Недоступно/невідомо» не показувати як нуль. Не називати зведення логів ростом м'яза, дозою чи activation percentage.

### 2.3 Мінімальний Stage 10A перед редизайном

**CURRENT at main `61e241d`:** `body-map-experience.tsx` has about 1.35k physical lines and 17 import declarations, combining URL/analytics orchestration, view controls and renderer composition. The analytics panel is already an independent component; navigation, camera, energy and performance calculations have pure/testable modules. Browser QA already covers viewer/fallback surfaces. This component size alone does not establish a useful extraction.

**Stage 10A measurement at main `61e241d`:** the approximately 1.35k-line experience owns URL/fetch/selection and page-level controls; `FullBodyScene` is about 570 lines, with Canvas/error/fallback composition adding roughly 80. Moving the scene would transfer, not reduce, its WebGL dependencies and would not lower browser/WebGL test setup. The accepted plan explicitly keeps the 3D scene, renderer/quality algorithms, CSS, assets, APIs, formulas and taxonomy outside Stage 10A. Existing panel/pure-module/browser-QA seams already cover neighboring responsibilities. A narrower split would add a component boundary without measurable fan-out or test-setup reduction.

Extraction дозволений лише коли щонайменше кілька незалежних presentation responsibilities підтверджені і конкретне extraction вимірювано знижує dependency fan-out або test setup. Тоді scope — тільки presentation composition з `body-map-experience.tsx` у вузькі компоненти в `src/components/body-map/`, їхні focused tests та пов'язані architecture docs в тому самому checkpoint. Зберегти owner state/selection, URL, API state, mapping, events і callbacks без зміни семантики. `body-map-training-analytics-panel.tsx`, V1 analytics/performance/energy/mapping modules, route/repository, CSS/tokens, assets/manifest, 3D scene, renderer/quality algorithms, formulas, taxonomy, URL, API, fallback та всі user-visible behavior залишаються поза Stage 10A. Якщо вимірюваного виграшу немає, оформити audited no-change/no-stage з evidence; концепцію 10B уже схвалено окремо.

**Stage 10A disposition — AUDITED NO-CHANGE/NO-STAGE at `61e241d`:** the bounded measurement found no extraction inside the allowed boundary with a measurable dependency-fan-out or test-setup benefit. The renderer extraction candidate is excluded by this plan's explicit Stage 10A boundary. A focused independent read-only review returned PASS on 2026-12-02 and confirmed no contradiction; all other Stage 10A Master Plan work remains backlog. No behavior/code change is needed for this prerequisite.

**Stage 10B — продуктова редизайн-фаза.** Концепцію власник схвалив 2026-12-02; Stage 10A пройшла як audited no-change/no-stage. Після окремого feature baseline можна підготувати та ітерувати конкретний design candidate. Власник погоджує фінальний visual design перед остаточним прийманням/інтеграцією. Продуктовий visual diff є навмисним і тестується окремою новою UI acceptance suite; frozen comparator baseline не перезаписується.

### 2.4 FPS, пам'ять і browser cache — без зміни assets

До feature зафіксувати cold/warm network waterfall, manifest/GLB bytes, parse-to-interactive, час першої готової сцени, frame-time percentiles під час сталого orbit/selection, renderer quality/DPR, JS heap і доступний browser/GPU memory evidence. Зафіксувати браузер, ОС, GPU/пристрій, viewport та кількість повторів. GPU memory не завжди доступна стандартизованому браузерному API — у такому разі позначати метрику UNKNOWN і використовувати повторюваний profiler/browser task-manager метод, не вигадувати число.

Оптимізація має спершу прибрати непотрібні повторні render/asset fetches, зайві об'єкти/матеріали, надмірний DPR і витоки на mount/unmount. Зберігати існуючі frameloop="demand" та quality tiers, якщо виміри не доводять потребу в точковому коригуванні. Не замінювати anatomy assets.

Для versioned GLB у `next.config.ts` налаштований річний immutable header, а content hash входить у runtime asset URL; однак фактичні headers/cache reuse через non-production preview path не перевірені. У B2 виміряти cold/warm browser waterfall та status/headers/bytes і перевірити hash-to-bytes invalidation. Ніколи не замінювати байти за незмінним immutable URL. Manifest зараз має інший version/hash contract і client fetch policy; його effective response/revalidation перевірити окремо, перш ніж змінювати. Зберегти звичайний HTTP/browser cache; Service Worker, IndexedDB чи власний cache layer — тільки якщо виміри доведуть, що наявний шлях не працює.

Acceptance 10B: браузерна QA на 360/390/768/1280 px; повна фігура й вибір залишаються читабельними; selection панель і URL відповідають; 2D fallback та keyboard navigation працюють. На однакових reference desktop і mobile профілях виміряти cold/warm waterfall, parse-to-interactive, p95 frame time під час контрольованого interaction і heap/memory delta після п’яти mount/unmount cycles. Ціль для доведених interaction bottlenecks — щонайменше 20% кращий p95 frame time без погіршення warm revisit; теплий cache hit не повторно завантажує незмінені versioned GLB bytes. Абсолютні локальні пороги команда встановлює з baseline/цільового класу пристрою як технічне рішення, без окремого owner gate.

## 3. Поточний стан продукту та розділення фактів

### Тренування, програми та сесії

- **CURRENT:** program-editor.tsx підтримує переставляння стрілками; drag-and-drop немає. Напрямні кнопки малі, «Прибрати» не має червоного destructive affordance.
- **CURRENT:** backend має reorder для вправ у сесії. deleteSessionExercise транзакційно видаляє StrengthSessionExercise та каскадно пов'язані StrengthSet; це втрачає вже записані підходи. Це підтверджений data-loss risk для прямої UX-дії видалення.
- **CURRENT:** програми є versioned snapshots, а сесія зберігає свій version. Майбутні зміни конкретної сесії не повинні переписувати версію програми.
- **CURRENT:** правило 30 хвилин існує в чистій функції session-inactivity.ts, але finalizeInactiveSessions викликається серверними Training service read paths. Це lazy expiry: без іншого серверного звернення після 30 хвилин фонове завершення не гарантоване. Коли ще немає completed set timestamp, inactivity rule нині лишає сесію ACTIVE; порожня сесія не має automatic expiry.
- **CURRENT:** завершення використовує timestamp поточного запиту; auto-rule вже повертає час останнього set, а пошук останнього set заснований на timestamps і має бути збережений. StrengthSet має completedAt і createdAt; live set creation записує completion timestamp, але schema не має startedAt чи достовірної тривалості самого підходу. Відсутній/legacy timestamp лишається unknown, а не відновлюється з rest.
- **CURRENT:** restBeforeSeconds optional і вводиться користувачем; BodyMap comparability перевіряє точний збіг цього поля. Його не можна трактувати як тривалість виконання підходу.
- **CURRENT:** manual History UI створює workout із типом, часом, duration та Active Energy. Ці поля не дають вправ і сетів.
- **CURRENT:** існуючі entryMode є LIVE та RETROSPECTIVE; RETROSPECTIVE сьогодні має інше призначення — імпорт уже наявного Garmin workout. PENDING означає очікування пізнього Garmin; UNMATCHED — явне остаточне рішення. Автоматичний NO_MATCH лишається PENDING.

### Model/Active Energy

- **CURRENT:** POST /api/forecast/action та POST /api/v1/model/recalculate очікують завершення recalculateModelEpisode у межах HTTP-запиту. Є profile-scoped beginActiveEnergyConvergence, heartbeat, покоління/lock semantics та durable Training refresh worker; route має in-process operation gate. Існування цих механізмів не доводить самостійне завершення model job після втрати процесу чи перезапуску.
- **UNKNOWN:** немає evidence, що саме триденний пропуск даних спричинив повідомлення 26–29 листопада; немає доказу, що створення програми змінило published historical exercise outputs. Ці повідомлення власника — симптоми для інцидентного аналізу, не встановлений root cause.
- **CURRENT:** immutable program version створюється окремо від сесійних snapshots. Програма не повинна інвалідувати вправи в історичних сесіях без змін source inputs.

### BodyMap, каталог та навантаження

- **CURRENT:** BodyMap уже має URL state, viewer quality/DPR metrics, 2D fallback, detail analytics, bilateral visual IDs, legacy/current exercise anatomy mappings, versioned GLB URL і конфігурований immutable GLB header; ефективний HTTP/browser cache hit ще не підтверджено.
- **CURRENT:** «Вправи за період» не є помітною основною кнопкою; це details. Поточні training analytics мають окремі requirements щодо logged performance і uncertainty.
- **CURRENT:** каталог має dumbbell wrist curl, але не підтверджено барбел-варіант «Згинання кисті зі штангою в упорі»; assisted pull-up — окремий варіант від звичайного pull-up.
- **CURRENT:** три load categories у constants: external weight, resistance band, bodyweight; існує ручний selector під час створення program/extra session exercise. Валідація external/band значень забороняє нуль. V1 accounting зберігає band nominal окремо від measured external load; bodyweight reference V2 вже надає історичну as-of масу тіла.
- **CURRENT:** є окремі weightKg, bandNominalResistanceKg, optional additional/assistance fields та legacy versioned snapshots. Старий accounting представляє допомогу позитивною величиною; не можна мовчки змінити sign/meaning JSON у місці зберігання.
- **UNKNOWN:** причина неоднозначності трьох наведених власником прикладів без сирих послідовностей сетів, exercise variants, дат, відпочинку, RIR і provenance не встановлена. Поточні правила відхиляють порівняння при null/відмінному restBeforeSeconds; мінімум для деяких directional assessment — чотири сесії, часовий span 28 днів, консенсус 0.65 та мінімум три пари. Ці пороги можуть бути чинниками, але не доказом причини кожного прикладу.

### History, Dashboard, Profile

- **CURRENT:** fetchDays клієнтськи перебирає /api/v1/days по 100 health-date rows до повної історії; API бере 100 записів із DailyHealthData, але training facts з іншого репозиторію формуються для ширшого date range. Це підтверджений запитний патерн/зайве завантаження для all-history; загальний perceived slowness має бути виміряний до висновку про повну першопричину.
- **CURRENT:** unified date-key pagination для health days і training-only days відсутня. У таблиці та графіків є спільний client state, тому table page state треба відділити від графічного time scope.
- **CURRENT:** Dashboard показує цільовий блок “Sync event status / Not tracked”; це UI-only видалення.
- **CURRENT:** edit-day details містять цільові feed/count/duration/resting-HR блоки. Зберігати первинні series та API/model використання.
- **CURRENT:** Profile не має HealthSync preference object; Profile endpoint, strict Zod schema, repository і settings form — ізольовані точки для підготовчого збереження. Імпорт даних/відображення лишаються поза scope.

## 4. Crosswalk до канонічного Master Plan

Наведено **явний disposition кожної стадії** канонічного Master Plan. ACCEPTED / REUSE означає використати наявні прийняті докази; PARTIAL — торкатися тільки необхідного підетапу; DEFERRED — зберегти як невиконаний backlog, не створюючи штучної залежності; N/A — відсутня пряма залежність для цього продуктового плану. Статус плану не є твердженням, що продуктові зміни вже виконані.

| Канонічна стадія | Застосування | Disposition |
|---|---|---|
| Stage 0 — Baseline/scope check | Перед кожним execution block | FULL recurring gate: перевірити актуальний SHA/branch, ledger, dirty та зайняті worktrees, path overlap і точні вимоги. Original `main`/`origin/main` baseline was `62c9c59`; local main now includes M1/P1/L1 and this plan update, while push/CI remains pending. Повторювати gate перед кожним наступним block. |
| Stage 1A — Comparator + frozen invariant corpus | Усі behavior-preserving changes та побічні ефекти | ACCEPTED / REUSE: Stage 1A прийнята; використовувати наявний comparator та fixtures, не перемальовувати frozen baseline. |
| Stage 1B — UI characterization baseline | Training, History, BodyMap UI | ACCEPTED captures on 725f6f6; do not repeat fully. Current local delta includes Training changes and L1 changes to the BodyMap analytics domain module; the BodyMap experience/scene/CSS/assets are unchanged. Reuse frozen captures only for unchanged characterization. Create the separate 10B feature baseline after B1 panel/content disposition and audited Stage 10A no-change/no-stage; concept approved 2026-12-02. |
| Stage 1C — Per-module/per-file coverage gate | Тільки модулі зміненого блоку | ACCEPTED / REUSE: застосовувати існуючий gate локально; не повторювати початкову інвентаризацію без конкретного gap. |
| Stage 1D — Delete-first simplification + minimum serving-preserving slot | Суміжна structural робота, якщо продуктова зміна її потребує | ACCEPTED / REUSE в cumulative Phase 1 PASS на `62c9c59`; не повторювати. Повертатися лише до конкретного нового path/risk. |
| Stage 1E — Complete measured Blue-Green + critical-path optimization | Release/serving behavior | ACCEPTED on `62c9c59`; reuse protected isolated deployment evidence and exact-main migration rehearsal. Former no-isolated-target finding was superseded by successful protected rehearsal. Do not repeat VPS or migration rehearsal absent a concrete changed-evidence gap. |
| Stage 2 — Activity cycle | Не є передумовою запланованих продуктових блоків | DEFERRED: залишити невиконаним незалежним refactoring backlog item. Не відкладати M1, History, Profile чи BodyMap до завершення Stage 2. |
| Stage 3 — Training accounting pure extraction | Load semantics чи чистий calculation seam | PARTIAL: тільки якщо L1 або B1 виявить необхідний ізольований pure seam; чинні формули й версійні accounting rules зберегти. |
| Stage 4A — Training session/program persistence seams | T1/T2/T3 та потрібні load writes | PARTIAL: лише безпечна session persistence, existing snapshots, empty deletion і вибрані поля історичного запису. |
| Stage 4B — Training matching/reconciliation | T3 no-sync та пізній Garmin candidate | PARTIAL: спершу reuse UNMATCHED/manual transition; зберегти PENDING для delayed Garmin та DIRECT_BACKFILL semantics. Новий стан/поле — лише якщо доведена неоднозначність consumer-ів. |
| Stage 4C — Training publication/refresh boundary | M1, L1 та зміни source training data | PARTIAL: тільки відтворений причинний invalidation/publication шлях; program-template edit сам собою не змінює historical session source. |
| Stage 5 — Strength mass cycle inversion | L1 bodyweight load interpretation | PARTIAL: reuse bodyweight-reference-v2 та історичну as-of масу; змінювати лише потрібне consumer mapping, без нової моделі ваги. |
| Stage 6A — Model Episode source/candidate extraction | M1 та I1, якщо calibration підтверджена | PARTIAL: M1 спочатку трасує поточний source/generation/currentness; I1 торкається тільки потрібного reference input. Snapshot source fingerprints зберегти. |
| Stage 6B — Unified transition/persistence seam | Лише вплив I1 на published model output | PARTIAL або N/A: використати тільки якщо вимір InBody реально змінює versioned output; зберегти CAS/publication fences і чинні consumers. |
| Stage 7A — Forecast application API boundary | M1 diagnostics action/status | PARTIAL: спершу перевірити чинні profile convergence lock/job status та worker. Persistent model-job state додається тільки якщо наявні механізми не забезпечують відновлення/дедуплікацію/currentness. |
| Stage 7B — Stepper reconciliation API boundary | Немає прямого consumer у цьому плані | N/A. |
| Stage 8A — Session UI presentation | T1/T2/T3 | PARTIAL: тільки доступні workout controls і потрібне поле historical date; не виконувати загальну UI-декомпозицію. |
| Stage 8B — Session request lifecycle | Race T1/T2/T3 | PARTIAL: зберегти operation IDs та існуючі транзакції; додаткові CAS/locking механізми лише якщо конкурентні сценарії доведуть gap. |
| Stage 9A — Training refresh worker steps | T2 empty-session expiry; умовно M1 | PARTIAL. Для T2 виявлено, що session expiry зараз не підключений до періодичного worker poll: використовувати вже наявні lazy-expiry виклики. Не додавати worker/scheduler лише для прибирання сесій. M1 може reuse Training worker тільки після окремої перевірки сумісності lifecycle. |
| Stage 9B — Health sync worker steps | P1 налаштування профілю | N/A: preference storage/UI не підключати до ingestion або worker. |
| Stage 10A — BodyMap experience composition | B2 redesign prerequisite | AUDITED NO-CHANGE/NO-STAGE at main `61e241d` on measured evidence in §2.3; focused independent read-only review PASS on 2026-12-02. No scene extraction: it is outside this bounded scope and yields no test-setup reduction. Full remaining Stage 10A Master Plan work stays in backlog. |
| Stage 10B — BodyMap redesign (новий продуктовий етап) | B2 UI/UX та runtime acceptance | CONCEPT APPROVED (2026-12-02); design iteration follows separate feature baseline; final visual design acceptance remains with owner. Це продуктовий stage, не існуючий refactoring stage. |
| Stage 11A — Calendar semantics | T3 historical local date та H1 page keys | PARTIAL або N/A: reuse чинні date/timezone helpers; змінювати тільки на відтвореній boundary помилці. |
| Stage 11B — Forecast compatibility inventory | I1 snapshot compatibility | PARTIAL або N/A: лише необхідна backward-compatible reader/version guard; чинні V1 snapshots не видаляти. |
| Stage 12A — Residual release-path inventory | Локальні продуктові blocks | DEFERRED / N/A для звичайних змін: зберегти невиконаний inventory у backlog; не повторювати release audit без зміни release path. |
| Stage 12B — Release recovery follow-up inventory | Локальні продуктові blocks | DEFERRED / N/A для звичайних змін: не губити follow-up у backlog і не запускати повний production/VPS rehearsal без конкретної зміни release contract. |
| Stage 13 — Final architecture/docs synchronization | Після прийнятих продуктово-архітектурних checkpoints | DEFERRED: фінальна синхронізація Master Plan/ledger залишається невиконаною. Stage-specific docs оновлювати разом із відповідним accepted checkpoint. |

### Product block mapping — стабільні execution IDs

| ID | Єдина назва execution block | Канонічні стадії та disposition |
|---|---|---|
| P0 | Phase 1/canonical readiness | DONE: Stage 0/current-tree reconciliation plus recorded cumulative Phase 1 PASS on exact `62c9c59`; reuse Stage 1A–1E evidence, no broad rerun. |
| M1 | Model та Active Energy: діагностика, причинний fix | Stage 4C/6A/7A/9A PARTIAL тільки на підтвердженому шляху. Найвищий продуктовий пріоритет і перший execution block; не залежить від завершення Training/catalog/BodyMap. |
| T1 | Редагування вправ і програм | Stage 4A/8A PARTIAL; Stage 8B тільки для доведеного race gap. |
| T2 | Session lifecycle, empty deletion і logged-set pace | Stage 4A/8B/9A PARTIAL; без нового timer workflow. |
| T3 | Historical training та Garmin no-sync | Stage 4A/4B/8A/8B/11A PARTIAL. |
| B1 | BodyMap logged-performance analytics | Stage 3 тільки для потрібного pure seam; аналітичні контракти окремі від дизайну. |
| B2 | BodyMap Stage 10A/10B | Stage 10A audited no-change/no-stage at `61e241d`; §2.2 concept approved. 10B final visual design remains an owner product-approval point. |
| I1 | InBody reference/calibration | Stage 6A/6B/11B PARTIAL за схваленим 2026-12-02 uncertainty-aware reference contract; технічні параметри вирішує команда. |
| L1 | Exercise catalog і load meaning | Stage 3/4A/4C/5 PARTIAL; старі дані та snapshots зберегти. |
| A1 | Anatomy/catalog evidence audit | Не є Stage 10A refactor; користується Stage 1A comparator для invariants. Mapping/assets changes не є частиною B2. |
| H1 | History optimization і вузький UI cleanup | Stage 1B refresh тільки якщо змінюється captured surface; Stage 11A лише за підтвердженим date-boundary issue. |
| P1 | HealthSync Profile preferences | Stage 9B N/A; окреме profile-only збереження, без ingestion consumers. |

Цей реєстр є єдиним джерелом execution IDs. Заголовки блоків у §6, порядок у §5, DB/comparator/checklist references і backlog використовують ті самі IDs та назви; не вводити паралельні літерні aliases. H1 включає History pagination і лише перелічені вузькі UI cleanup; B1 і B2 залишаються окремими аналітичним та UI/UX блоками.

## 5. Послідовність виконання

1. **P0 — DONE / Phase 1 accepted.** Використати вже наявний final cumulative PASS і закритий cleanup gate; CI/rehearsal/comparator повторно не запускати. Перед будь-яким майбутнім execution block перевірити свіжий SHA/ownership/path allowlist.
2. **M1 — найвищий продуктовий пріоритет і перший execution block.** Почати з причинної діагностики моделі та Active Energy; виправляти тільки підтверджені шляхи. Не чекати Training, catalog чи BodyMap. Відокремити source changes, обґрунтований recompute, зайву invalidation і recompute без зміни output. Спершу reuse profile convergence/locks/status і сумісного worker lifecycle; persistent model job — лише за доведеного browser/process-restart recovery gap.
3. **Паралельно з M1, за незалежних allowlists:** H1 History pagination та перелічений у H1 вузький UI cleanup; P1 Profile preferences; read-only A1 anatomy evidence; B2 preparation after Stage 10A, while 10B baseline/design candidate follows B1 panel/content disposition. Жоден не очікує завершення unrelated Training/catalog work; не ділити спільні файли чи persistence boundaries.
4. **T1, T2, T3, L1 та B1 — незалежні продуктові цілі з локальними залежностями, не один каскад.** Об'єднувати роботу в спільних Training persistence/API файлах лише в одному інтегрованому checkpoint. T2 використовує чинні completion timestamps і не залежить від L1; T3 historical entry має окремий lifecycle від live timeout; B1 використовує T2 pace context лише за достатніх достовірних timestamp observations.
5. **B1 — logged-performance analytics.** Спочатку аудит raw-set evidence та чинних comparability exclusions; перерахунок лише з достовірних полів. Новий pace-context опирається на completion intervals з T2, коли їх достатньо; брак timestamp не заповнювати.
6. **I1 — InBody calibration.** Науковий підхід схвалено 2026-12-02; далі мінімальне profile-owned measurement persistence, as-of consumers і uncertainty. Не блокує M1, H1, P1 чи Training blocks.
7. **B2 — BodyMap redesign.** Концепцію responsive desktop/mobile схвалено 2026-12-02; Stage 10A audited no-change/no-stage. Після стабілізації B1 panel/content та окремого feature baseline створити 10B design candidate з visual/interaction QA і вимірами FPS/пам'яті/cache; фінальний visual design погодити з власником до остаточного приймання/інтеграції. Не чекати на не пов'язані каталог/anatomy роботи, якщо їхні файли та contracts не змінюються.
8. Виконувати цей execution order. Для кожного блока: scoped acceptance на exact diff, independent audit, виправлення/re-audit конкретних знахідок, exact-SHA CI та required migration checks; canonical Master Plan/ledger оновлювати тільки фактичними результатами. Push залишається неавторизованим, тож external CI не запускати до окремого дозволу.

### Паралельність і path ownership

M1 diagnosis має найвищий пріоритет і не залежить від завершення Training, catalog, A1 чи B2. Після старту M1 незалежно можуть виконуватись H1 History optimization та перелічений UI cleanup, а також P1 Profile preferences; A1 і B2 feature preparation можуть іти паралельно за незалежного path ownership. I1 science contract схвалено 2026-12-02, тож implementation більше не має owner-decision dependency. B2 10A audited no-change/no-stage; 10B final baseline/design candidate follows B1's panel/content disposition, with final visual approval remaining an owner decision. Жоден блок не очікує завершення всіх Training/catalog задач.

Розділяти паралельні зміни дозволено лише після актуального path allowlist/status. Не віддавати одночасно спільні training.service.ts, training.repository.ts, training.constants.ts, training.schema.ts, history-client.tsx, body-map-experience.tsx або Prisma migration history різним виконавцям. Незалежні workstreams залишаються паралельними за логікою, навіть якщо інтегруються послідовно через спільні файли.

## 6. Execution blocks

Кожен блок є окремою майбутньою одиницею приймання. Фактичні filenames уточнюються після P0 та повторної перевірки SHA; нижче наведені знайдені поточні точки, а не дозвіл змінювати весь список. Порядок виконання визначений у §5, а цей розділ групує scope за продуктовими поверхнями.

### T1 — Редагування вправ і програм

**Обсяг:** current-session builder (із програмою і без), програмний редактор, список тренувань.

- **Мінімальний refactor:** reuse reorderSessionExercises persistence і чинні exercise editor mutations. Перевірити operation revision та snapshot contract. Новий state manager не потрібен.
- **Feature:** пов'язати UI переставляння сесій з існуючим reorder API; дозволити додати та переставити вправи; у program editor додати pointer/touch-friendly reorder і keyboard alternative, зберегти стрілки, збільшити їхні touch targets, стилізувати «Прибрати» червоним. На training home прибрати лише видиму версію (напр. v9), лишити exercise count і внутрішнє versioning.
- **Безпечне вилучення:** якщо сетів ще немає — використати чинне видалення вправи. Якщо сети вже записані — зберегти рядок вправи й усі сети та запропонувати завершити вправу/пропустити решту підходів. Перед зменшенням plannedSets через наявний update path перевірити семантику динамічної сесії та контракт plannedSets: 0; де 0 означає відсутність фіксованої цілі, його зберегти. Знижувати plannedSets до кількості записаних сетів лише там, де це сумісно з цими контрактами. Не викликати cascade delete і не додавати omission state/DB field; якщо наявний API не може представити сумісну поведінку, спершу визначити мінімальний варіант за доказом.
- **Invariants:** workout edit не змінює program version; усі вже записані set values, IDs, operation tombstones, timestamps, source provenance й accounting snapshot лишаються. Порядок сесії не змінює історичний порядок виконання чи калорій.
- **API/DB/UI:** UI/API використовують повний ordered ID set; optimistic update має rollback при conflict. Перевірити PATCH/update, dynamic-session semantics і plannedSets: 0 до вибору чинного шляху для завершення вправи. Новий omission state чи DB field не планувати наперед. Жодної зміни template version format.
- **Tests/comparator:** reorder round trip program і standalone session; keyboard/pointer/touch reorder; save/reload; stale revision conflict; remove без сетів; remove із сетами, history/export/accounting зберігають їх; повторний запит idempotent; program snapshot незмінний. Frozen behavior comparator для незмінених session reads; окремі feature tests для нового UX.
- **Acceptance:** 360/390/768/1280 px, keyboard та touch reorder однаково збережені; стрілки лишаються робочими та більшими; видалення із сетами не зменшує set count і не прибирає historical detail; home показує «8 вправ», без v9.
- **Independent audit:** exact mutation diff, cascades, authorization/profile ownership, stale-request behavior та snapshots.
- **Git/rollback:** один checkpoint на UI і endpoint/persistence contract. Rollback коду не видаляє вже записані сети; additive column не очікується.
- **Size/deps:** M; незалежний від M1, H1 та P1, з точковим узгодженням спільних Training persistence paths.

**CURRENT execution checkpoint:** T1 commit `112db92` was integrated into local canonical `main` as `598bb91`. The already-existing full-permutation session reorder API/UI, program-editor arrows/drag, removal guard for exercises with recorded sets, and `plannedSets: 0` dynamic-session handling were preserved. The implementation removes visible program version text while retaining exercise count, and raises only session Earlier/Later controls from 37.6 px to the requested 44 px. Focused hub/program/session UI checks passed 12 tests; session reorder service and route checks passed 2 tests; targeted ESLint and `git diff --check` passed. Independent T1 review initially found the undersized buttons; the focused re-audit after the CSS fix returned **PASS**. No persistence/schema/analytics changes were needed. Real-browser QA and exact-SHA CI remain open; T1 is **PARTIAL**.

### T2 — Session lifecycle, порожні сесії та темп підходів

- **Lifecycle and pace implementation checkpoint (2026-12-03):** локально інтегровані `8d0faed` і `b9f5442`. Empty ACTIVE LIVE sessions видаляються при manual finish або наступному lazy-expiry trigger після 30 хвилин від `webStartedAt ?? createdAt`; записані сети блокують видалення під чинним profile lock, а pending create operation лишає сесію активною до повторної оцінки. Non-empty finish використовує максимальний `completedAt`, а legacy `createdAt` fallback — лише якщо completion times відсутні в усіх сетів. Темп виводиться лише для завершених LIVE sessions із достовірних timestamp-ів: додатні сусідні інтервали, хронологічне сортування зі stable set ID tie-break, непарний зайвий інтервал у першій половині, щонайменше два інтервали; обидва середні значення мають explicit sample counts. Ретроспективні сесії не отримують inferred pace. Нових полів, worker чи scheduler немає. Lifecycle suite пройшов 5 файлів / 162 tests; pace suite — 4 файли / 54 tests; ESLint і `git diff --check` пройшли. Незалежний pace audit та re-audit: PASS. Full `tsc --noEmit` лишається blocked загальними checkout issues (missing Better Auth modules, ungenerated `RouteContext`, stale generated Prisma HealthSync field), без помилок змінених T2 файлів. Browser QA та exact-SHA CI не виконані; T2 залишається PARTIAL до цих gate. DB/DDL/prod не використовувалися.
- **Мінімальний refactor:** reuse pure session-inactivity rule, existing StrengthDiarySession timestamps, profile advisory lock and set-create operation IDs/transactions. Expiry runs through existing lazy-expiry request paths; no periodic session sweep is currently wired. Не додавати startedAt/duration field, timer workflow, idle-state column, queue table, scheduler чи новий worker.
- **Timeout без першого підходу:** для ACTIVE live session deadline відраховується від наявного webStartedAt, а якщо він відсутній — від createdAt. Після 30 хвилин без першого set сесію видалити; не переводити її у прихований завершений workout і не залишати у History.
- **Timeout з підходами:** відлік 30 хвилин поновлюється записом нового виконаного підходу. Перевірка canonical main виявила, що немає періодичного виклику expiry sweep; застосувати чинні lazy-expiry тригери (`getActiveSession`, звичайний `getSession`, `startSession`, `startDynamicSession`). Після порогу cleanup матеріалізується під час наступного такого запиту; не додавати worker чи scheduler. Browser/tab state не змінює правило. При idle timeout або ручному finish встановити end timestamp за максимальним записаним completedAt, а createdAt використовувати лише коли всі старі сети не мають completedAt; не брати час timeout чи натискання finish за кінець виконання.
- **Ручне завершення:** та сама транзакційна finish path перечитує сесію та її сети. Якщо set немає — негайно видаляє сесію; якщо є — зберігає workout і встановлює end timestamp за останнім хронологічним recorded completion. Історичні записи без достовірного completion time не отримують вигаданий час виконання.
- **Race та idempotency:** використати чинний profile advisory lock, transactional writes і operation IDs. Expiry перед видаленням порожньої сесії атомарно перевіряє відсутність сетів та PENDING create-set operation. Якщо writer першим записав set, видалення відмовляє і lazy expiry оцінить сесію знову; якщо видалення завершилось першим, застарілий writer не зможе створити set у вже видаленій сесії. Сесію видаляти як порожню; не залишати її terminal/hidden у History. Повторний expiry/manual finish є безпечним no-op через чинний idempotency шлях; нове lifecycle state або timer record не додавати без виявленого gap.
- **Темп тренування без дій користувача:** тільки для live sessions з достовірними completedAt взяти завершені сети, впорядкувати за часом (tie-break стабільним set ID), утворити додатні різниці між послідовними completion timestamps у секундах. Це інтервали між логуванням завершених сетів; вони можуть включати виконання, відпочинок та затримку внесення. Не називати їх фактичною тривалістю виконання підходу і не виводити їх із restBeforeSeconds, createdAt чи session start.
- Розділити послідовність інтервалів на першу і другу половини тренування; при непарній кількості перша половина отримує один додатковий інтервал. Обчислити середнє окремо для кожної половини й передавати кількість інтервалів. Для порівняння потрібні щонайменше два додатні інтервали загалом, щоб обидві половини мали observation; інакше показати unavailable. Це внутрішнє технічне правило, не owner gate. Invalid/null/не-live timestamps та нульові/негативні intervals виключити; історичні набори не домальовувати.
- **DB/API:** не потрібні нові session/set fields. Зберегти existing optional restBeforeSeconds для сумісності старих записів, але прибрати його як умову comparability та не просити ручного введення. Результат pace є похідним з існуючих timestamps і не змінює analytics API контракт поза необхідним optional context presentation.
- **Tests/acceptance:** порожня session видаляється через 30 хв від webStartedAt/createdAt і негайно при manual finish; browser закритий; worker restart/retry; duplicate expiry; race set write vs expiry/manual finish; operation replay; chronological max completion independent of exercise order; completed sets збережені; RETROSPECTIVE excluded; null/equal/out-of-order/malformed timestamps; positive interval filter; odd/even split; first-half extra interval; minimum sample/unavailable; показник має label «Середній інтервал між завершеннями підходів (може включати відпочинок)» і не називається set duration.
- **Rollback/audit:** повторно переглянути transaction boundary, idempotency keys, session deletion та історичний read path. Worker rollback не відновлює порожні sessions і не видаляє збережені сети.
- **Size/deps:** M; не блокує M1/H1/P1 чи L1. B1 може використати pace лише коли є достатня coverage.

### T3 — Історичні тренування та Garmin no-sync

**Historical entry**

- **Мінімальний refactor:** reuse exercise/set session UI та server validators. Не переписувати існуючий Garmin direct-backfill flow.
- **Feature:** в edit-day UI прибрати стару ручну workout форму «тип/час/duration/active energy». Замість неї: «Записати за програмою» або «Записати без програми». Дата й обрана програма залишаються клієнтською чернеткою до першого записаного сету; без сету не створювати й не зберігати тренування в історії. Перший сет і MANUAL_RETROSPECTIVE session з date-only trainingLocalDate у timezone профілю створюються атомарно. createdAt є лише часом внесення, а не часом події, темпу, accounting чи live timeout origin; не передавати його як completedAt або startedAt.
- Програмний запис фіксує обрану program version як session snapshot на момент створення. Усі вправи/sets/reps/load зберігаються. Цей UI не має введення часу: timestamps виконання, хронологія всередині сесії та тривалість залишаються unknown; createdAt означає тільки внесення запису. Не вводити пульс, Garmin чи Active Energy. History показує «Внесено заднім числом», але дата події лишається вибраною.
- MANUAL_RETROSPECTIVE не бере участі у live 30-хвилинному timeout та автоматичному Garmin matching. У History/accounting враховуються set observations відповідно до чинних contracts, але відсутні timestamps не перетворюються на facts.

**No-sync**

- **CURRENT:** UNMATCHED є явним фінальним станом, PENDING чекає відкладений Garmin; автоматичний no-match не завершує очікування.
- **PROPOSED:** дія dashboard/training home «Позначити як без синхронізації» використовує чинний manual transition до UNMATCHED з MATCH_METHOD.MANUAL, якщо він однозначно знімає session зі списку PENDING. Не додавати окрему disposition/state/decision timestamp за замовчуванням; зберегти наявний audit/update timestamp. Якщо конкретний consumer не може розрізнити явне рішення від авто no-match, довести це тестом і лише тоді запропонувати мінімальне additive поле.
- Після рішення session не відображається в списку «Очікує Garmin», але sets і diary-only факт залишаються. При пізньому Garmin event система зберігає рішення і показує окрему review candidate для ручного зв'язування/відміни рішення; ніколи не auto-match, не копіює фіктивні дані та не показує «успішно синхронізовано».
- Підтримати undo наявним manual transition назад у чинний pending/matching шлях, profile isolation, повторний запит та audit/update semantics. Пізній Garmin event лишається окремим review candidate і не змінює UNMATCHED запис автоматично. Ретроспективний ручний запис не вважається no-sync LIVE session.
- **Tests/acceptance:** local-date/DST; LIVE vs retrospective timestamps; abandoned zero-set draft leaves no session/history row; atomic first-set/session creation; no retrospective timeout; program snapshot; step/set CRUD; list/History display; duplicate save; no fake fields; pending→no-sync; incoming late Garmin candidate remains review-only; undo→manual match; matched event not duplicated; access isolation.
- **Size:** L; touches Stage 4A/4B, 8A/8B and narrowly 11A. Session lifecycle is independent from model diagnostics and catalog work.

**T3 no-sync focused implementation checkpoint (2026-12-03):** Local canonical `main` commit `38b8c2c` preserves existing `{workoutId}` match payloads and adds an explicit `resume-pending` action on the same authenticated endpoint. It is eligible only for a completed LIVE session currently `UNMATCHED + MANUAL` with no linked workout. The repository checks the expected status/method/workout under the existing profile lock before resetting to `PENDING`; existing invalidation/accounting materialization paths are reused. Automatic matching continues to exclude manual decisions, while late workouts remain visible as manual candidates. The UI keeps manual unmatch available for completed matched sessions and gives no-sync sessions an explicit “Resume waiting for Garmin” action. No DB field, lifecycle state, worker, migration or DDL was added. Focused Training service/schema and session UI suites passed 2 files / 93 tests; targeted ESLint and `git diff --check` passed; focused independent re-audit returned **PASS** after correcting a manual-unmatch visibility regression. Browser QA and exact-SHA CI remain open. T3 remains **PARTIAL**: date-only manual retrospective entry is not implemented. Current RETROSPECTIVE represents Garmin-linked backfill, and no existing persisted date-only session value can express the approved manual event date without fabricating a timestamp. Preserve this requirement for a separately scoped additive data/API/history implementation; database/DDL execution remains separately controlled.

### B1 — BodyMap logged-performance analytics

- **Мінімальний refactor:** перетворити чинну пару body-map-training-performance-v1.ts та body-map-training-analytics-v1.ts на testable pure inputs only where the existing seams do not already permit vectors. Не створювати новий scoring framework.
- **Evidence review:** для прикладів жиму гантелей 34.8×7→37×7, сидячого жиму 21×6→26×8 та розведення 26×6→32.3×5.5 зібрати лише дозволені owner/session fixtures: exact stable exercise key, per-hand vs combined load, set values/means, chronological order, bodyweight/additional/assistance provenance, RIR, dates, number of sessions, rest values, and assessment trace. Встановити для кожного прикладу, чи достатньо доказів і який саме comparator gate повертає ambiguity. Не виводити індивідуальні показники з rounded averages, коли реальні set rows відсутні.
- **Правило оцінки:** versioned logged-performance assessment розглядає напрям зміни виконання в межах того самого exercise variant/load meaning; більше валідної ваги при тих самих повторах і більше валідних повторів при порівнюваному навантаженні є прямими позитивними logged indicators. Пара «більше навантаження / менше повторів» оцінюється з усіма сетами, відповідним bodyweight/assistance load та невизначеністю; не вводити універсальний e1RM чи arbitrary score без доказової користі. RIR, порядок, кількість сесій, pace context, gap і coverage можуть підвищити/знизити впевненість, але missing context — це unknown, не нуль і не автоматична регресія.
- Якщо дві live sessions порівнюються, зіставляти first-half pace mean лише з first-half pace mean, а second-half mean — із second-half mean; зберігати обидва sample counts і показувати within-session зміну окремо. Pace interval може включати відпочинок і logging delay, тому сам по собі не є доказом росту сили чи регресії та не називається duration set. Вплив pace на comparability вирішувати за наявною analytics evidence; не додавати новий довільний threshold.
- Обов'язково прибрати вимогу вручну заданого rest як псевдо-доказ тривалості, не переписуючи історичні nulls. За достатньої coverage порівнювати лише first-half з first-half та second-half з second-half completion-interval means; це інтервали темпу, а не фактична тривалість виконання сетів. Session-level coverage впливає на context confidence. Lighter-session assessment лишається явним; не позначати прогрес без достатніх comparable observations.
- **Дії:** не оголошувати три приклади доведеним дефектом. Після review raw evidence команда фіксує обґрунтований expected status per case; missing set histories залишають результат невідомим. Synthetic test vectors зберігати окремо від підтверджених regression fixtures.
- **UI:** у body-map-training-analytics-panel.tsx зробити «Вправи за період» помітним контролом; кожна вправа має відкривану деталь, лічильник/chevron і keyboard semantics. Для нового дизайну layout можна інший, але data contract незмінний.
- **Tests/comparator:** regression vectors зі згаданими трьома прикладами; lower/greater reps/load; bodyweight kg as-of; assisted less-help means harder; equipment/handedness mismatch; missing rest/time; insufficient sessions/span/pairs; one lighter session; stale/unknown mapping; no-progress, regression, mixed and ambiguous. Compare existing fixture unchanged unless a distinct behavior change has approved expected output.
- **Acceptance:** кожен assessment має пояснювану причину, source scope, число сесій та data availability; no hypertrophy claims; достатні вправи не лишаються ambiguous тільки через відсутнє ручне rest field; insufficient histories залишаються explicit insufficient/uncertain.
- **Size/deps:** L; evidence review може йти паралельно з M1/H1/P1. Pace context використовує T2 timestamps, коли вони є; Stage 10A/10B не змінюють analytics contract.

**CURRENT B1 implementation checkpoint (2026-12-03):** Candidate commit `6ee4840` adds direct-only logged-performance trends and inline session evidence; QA follow-ups `7bf6839`, `eddf5e6`, `a59e8fd`, and `7fa6769` were independently re-audited and integrated into canonical local `main` as `8b4e39b`, `b554b16`, `843fc60`, `1de75f3`, and `e344195`. The panel keeps current V3 role-based direct/assisting exposure, direct-set performance trend, session/source review links, previous-exercise context, phase history and unavailable-vs-zero nutrition/sleep context; it does not claim hypertrophy or muscle growth. All five coverage/source controls are restored, including raw unmapped rows. Group summaries distinguish direct, assisting and deduplicated unique counts; a mixed biceps case verifies 1 direct + 1 assisting = 1 unique set. Independent exact-candidate re-audit returned **PASS**; it qualifies direct roles as current V3 mapping, not scientifically validated muscle-specific outcomes, while A1 evidence gaps remain tracked separately. On exact canonical main, focused analytics/panel suites passed 38/38, targeted ESLint (CSS Module reported ignored), QA script `node --check`, and `git diff --check` passed. Full mocked-API browser QA passed at 360/390/768/1280/1440/1920 px, 376 scene meshes, four periods returning 200, no overflow or unexpected page/console/request errors; source review verified all five filters and raw unmapped-row visibility. No anatomy assets, taxonomy, physiology or analytics DTO contract changed. External exact-SHA CI is pending because push is not authorized; B1 remains **PARTIAL**. QA evidence is in the task-owned B1 worktree `.qa-artifacts/final/qa-report.json`.

**Focused canonical-plan re-audit (2026-12-03, exact pre-edit main `65e5cee506706cb0efd530616397b36ef563d5b7`):** independent read-only review returned **PASS**. The five integrated commits match the audited candidate patch IDs, and the plan/ledger agree on the 38/38 exact-main tests, source review, six browser widths, 376 scene meshes, period responses, five filters, deduplicated counts and current-V3 role qualification. No edits or tests were made by the reviewer. B1 remains **PARTIAL** pending exact-SHA CI.

### B2 — 3D BodyMap UI/UX redesign і runtime acceptance

- **Stage 10A:** AUDITED NO-CHANGE/NO-STAGE at `61e241d`; see §2.3/§4. All residual canonical Stage 10A items stay in backlog.
- **Stage 10B:** після окремого feature baseline створити й ітерувати design candidate на основі схваленої 2026-12-02 концепції §2.2: desktop/mobile composition, модель/selection controls, muscle selection/highlights, analytics inspector hierarchy та доступність. Власник погоджує фінальний visual design перед остаточним прийманням/інтеграцією. Візуальна мова — Balanced Premium Health Analytics.
- Runtime scope включає interaction frame-time/FPS, heap/memory after repeated mount/unmount, cold/warm load/parse, HTTP browser cache hit/revalidation та asset version invalidation. Спершу оптимізувати поточну demand-render/cache architecture; без нової cache framework, Service Worker чи IndexedDB, якщо виміри не доведуть їхню необхідність.
- **Invariants:** anatomy assets, taxonomy, exercise mappings, physiology, analytics DTO/contracts, URL selection, bilateral semantics і 2D fallback залишаються незмінними для дизайну.
- **Acceptance:** responsive real-browser QA на 360/390/768/1280 px; keyboard/touch/focus/contrast/reduced motion/localization/loading/error/empty states; візуальна відповідність затвердженому concept; performance до/після на однакових reference desktop/mobile профілях, p95 interaction frame time, warm GLB transfer і повторні mount/unmount. Метрики та локальні пороги задає команда з baseline evidence; додаткового owner gate для performance numbers немає.
- **Owner decision:** §2.2 concept approved 2026-12-02; final visual design approval remains required before final acceptance/integration.
- **Size/deps:** L–XL; 10A audited no-change/no-stage. 10B design candidate follows the separate feature baseline after B1 panel/content disposition, because both blocks own the same BodyMap analytics presentation files; no dependency on unrelated blocks.

### M1 — Діагностика моделі та Active Energy

**CURRENT execution checkpoint:** commit `121f51b3576f579fe4148637b7f17ce53e2b3a84` locally integrates the focused manual-recalculation lifecycle fix into canonical `main`. Targeted unit suite passed (5 files / 26 tests), TypeScript `--noEmit`, targeted ESLint, and diff check passed; focused independent audit returned PASS. No database or migration was applied. Required exact-SHA CI is pending because push is not authorized; this checkpoint is not final block acceptance until that gate is completed.

**Initial M1 source diagnostic checkpoint (2026-12-03; superseded by isolated evidence below):** read-only source review found no reproduced invalidation defect from immutable program-version creation: historical sessions keep `programVersionId/number`, while mutable template rename is excluded from V7 input identity; explicit session-program changes remain the separate invalidating path. Added an explicit regression test at commit `2506ae0`: a real program version 2 write advances the current pointer while a recorded historical session still references version 1 and retains the same canonical V7 input fingerprint; focused tests passed 45/45 and independent re-audit returned PASS. At this earlier checkpoint, the test did not compare Active Energy generations/candidate/published outputs. The incident cause is **UNCONFIRMED**; no formula, source or invalidation fix is justified from source inspection alone. The diagnostics page already uses profile-scoped durable `TrainingRefreshJob` queue/worker, generation fencing, retry status, and currentness gates; no second model-job abstraction is indicated. Focused lifecycle tests cover queue, retry/fencing and convergence restart paths. The synchronous recalc endpoint is not used by the diagnostics page.

**M1 isolated PostgreSQL integration checkpoint (2026-12-03; commit `e3aa3b6`):** provisioned only the pinned PostgreSQL image in a disposable loopback test container and applied the local 83-migration history to `bodycast_training_history_stage01_test`; no production connection or data was used. The liveness integration suite passed 3/3 tests, covering stalled lease revocation, expired lease reclaim, old-token rejection and publication-block recovery. The focused `model-episode.integration` test now follows the current async contract: the Diagnostics action returns `202` with a durable generation; the existing worker completes it; production and Unified generations become current and V4 readiness passes. For a synthetic unmatched strength workout, the test hashes the raw source inventory and canonical Active Energy publication before/after. The raw source fingerprint stays stable; the published candidate set/resolution digest changes from device kcal to the current model-strength MET fallback, advances its resolution revision, and remains non-stale/current. This is expected under the existing source-priority policy, not evidence that raw inputs changed. Focused integration, ESLint, diff check and independent re-audit passed. The fixture uses a scoped synthetic 2041 application clock only while processing the job and restores it in `finally`; it does not change PostgreSQL's clock.

**Remaining M1 evidence:** production incident causality is **UNCONFIRMED** and cannot be established against production because production DB access is out of scope. The isolated test demonstrates persisted lease recovery/reclaim, but does not terminate and relaunch a separate worker process. Numeric evidence is assertion-based synthetic hashes rather than owner data. No formula/source/invalidation patch was justified. M1 remains **PARTIAL**; exact-SHA CI is pending and no push was made.

**M1 current-source/lifecycle confirmation (2026-12-03):** canonical source confirms `/api/forecast/action` enqueues manual recalculation on the existing profile-scoped `TrainingRefreshJob`; GET returns persisted queue state, and the existing worker owns lease claim, progress, retry, generation fencing and Active Energy/Unified convergence. A targeted current-main run passed 6 focused unit files / 16 tests (forecast action route, diagnostics route, worker context/liveness, convergence fence, and Active Energy publication currentness). This is unit evidence only; it does not replace controlled PostgreSQL close/restart/reclaim/currentness evidence. Environment has no configured `DATABASE_URL` or `BODYCAST_TEST_DATABASE_URL`; no database was accessed.

Це два пов'язані diagnostics, але два незалежних твердження і два acceptance contracts.

**Діагностика перерахунку незмінених історичних вправ**

- Відтворити початковий і змінений session/source fingerprint, set-level accounting publication, active-energy generations, candidate snapshot та published outputs для create/update program, set add/remove/reorder, і справжнього змінення historical source.
- Розділити «job запустився повторно», «source invalidated», «active-energy числовий результат змінився» і «оновився snapshot». Визначити всі межі інвалідації та причинний path від template version до session.
- Якщо program creation тільки створила immutable нову версію, а старі session inputs/fingerprints не змінені, не вводити помилкову інвалідацію чи формульну правку. Додати тест «новий program version не змінює історичну незмінну session output». Реальна зміна ваги/сетів/джерела продовжує правильно інвалідувати.
- Мінімум: Stage 4C publication/invalidation/Stage 6A source seam тільки у фактичній точці дефекту; зберегти idempotence, generation fence та chronological order.

**Lifecycle перерахунку моделі та /diagnostics**

- Розкласти інцидентні симптоми за request, process logs, queue generations, data coverage/missing dates, job leases, publication currentness, refresh snapshots, concurrent requests і retries. Відокремити модельний re-run від Active Energy convergence та Unified V1 publication.
- **PROPOSED lifecycle, з KISS gate:** спершу перевірити profile-scoped convergence lock/generation, persisted status та вже запущені workers на здатність завершувати model recalculation після закриття HTTP request, process restart, duplicate tab request і повторного відкриття diagnostics. Не припускати, що Training worker сумісний із model ownership. Якщо існуючі механізми не забезпечують browser-independent completion, deduplication, persisted status/retry та publication currentness, додати одну вузьку persistent model-job record/request і підключити її до найближчого чинного server execution lifecycle. Не створювати generic orchestration framework чи окремий worker без доведеного gap.
- GET status показує серверний queued/running/completed/failed/stale, без фейкового процента. Останній реальний stage відображати лише якщо він є. Reload сторінки читає persisted status. При failure показати finite error/retry state, не нескінченне loading.
- /diagnostics: централізований помітний spinner/динамічний текст у робочому canvas, блокування action/content під час конкретної операції, aria-live status і доступна навігація/AppNav. Poll status та автоматично refresh result після publication; запобігти ще одному запуску на всіх вкладках серверним profile gate, а не тільки actionRef.
- Перевір missing-data contract: unknown vs zero, partial coverage, gap handling, date bounds, timezone, recoveryRequired logic; не створювати записи для відсутніх днів.
- **Tests/acceptance:** close browser after enqueue; worker restart/reclaim; lease expiry/fencing; duplicate calls from two tabs; profile isolation; failure+retry; idempotent repeat; missing three-day range fixture; publication failure keeps status stale/failed; successful current source snapshot and diagnostics reload; task error not stuck; no fake progress percentages. Production symptoms залишаються UNCONFIRMED до доступної evidence.
- **Size/deps:** XL якщо потрібен durable model-job; M якщо чинна durable модельний job вже є та треба лише wiring/fix. Перед реалізацією обсяг обирається доказом. Не запускати production replay або repair.

### I1 — InBody reference та calibration

- **CURRENT:** активна V7 споживає daily weight/bodyFatPercent; Unity/energy/forecast/goal читають published episode/snapshot chain. У коді немає InBody storage. Інші показники звіту — SMM, вода, BMR, BMI, visceral fat, ECW/TBW, minerals, segment scores — не виявлено як прямі входи активних моделей.
- **Мінімальний refactor:** тільки чиста функція трансформації допустимого InBody payload та as-of source adapter, якщо пряме підключення до поточної observation pipeline неможливе; не дублювати весь model read path.
- **Feature proposal:** additive, profile-scoped BodyCompositionReferenceMeasurement зі measuredOn, enteredAt, source/device/model і лише measured weight + BF%. Fat mass = weight × BF%; FFM = weight − fat mass — derived, не третій незалежний ввід. BMR у звіті не приймати як measured. Дублювання домашніх raw observations заборонено.
- Використовувати measurement тільки від дати виміру далі; ні back-date leakage, ні заміна щоденних health records. Зробити reference observation noisy, з device/protocol-aware uncertainty. **APPROVED scientific method (2026-12-02):** InBody є датованим device-specific noisy reference з явною невизначеністю; він не задає універсальний BF% offset, не hard override-ить домашню серію та не переписує минулі snapshots. Будь-який вплив на модель можливий лише вперед від `measuredOn`. Точні coefficients, uncertainty floors, outlier behavior і bounded influence команда визначає з evidence. У контрольованому дослідженні InBody 770 мав високу повторюваність, але проти DXA BF% у середньому був нижчим на 4.0 percentage points (SD 2.8; SEE 2.6), а FFM — вищою на 2.8 kg (SD 2.1; SEE 2.2); це невелика вибірка і конкретна модель, тож результат не обґрунтовує універсальну поправку для всіх пристроїв/людей ([Looney et al., 2024](https://www.frontiersin.org/journals/nutrition/articles/10.3389/fnut.2024.1491931/full)). ESPEN рекомендує стандартизувати умови серійних BIA вимірів: однаковий час доби, fasting, спорожнення сечового міхура, відсутність недавнього exercise та запис ваги/зросту під час виміру; гідратація, їжа й exercise змінюють умови вимірювання ([Kyle et al., ESPEN guideline](https://espen.org/documents/BIA2.pdf)). Це не дозволяє змінювати raw scale history чи вже збережені snapshots.
- **DB/API:** одна profile-owned additive table із FK/cascade/unique policy, measured-date index, provenance/audit. Зберігати schema-versioned snapshots; читачі legacy snapshot продовжують бачити прежнє представлення. Жодної міграції raw scale rows, historical observation, active published state чи forecast history.
- **Tests/acceptance:** validation/physical bounds; date timezone; duplicate/reference history; scale data unchanged; measurement не впливає на попередні snapshots; as-of-day only; future reference не впливає сьогодні; uncertainty/no-data; same source reproducibility; profile isolation; V7/Unified/Forecast/Goal consumers unchanged при відсутніх даних. Ізольована PostgreSQL migration/rollback rehearsal на test DB.
- **Owner decision:** APPROVED 2026-12-02 — uncertainty-aware reference contract вище. Коефіцієнти, uncertainty thresholds і реалізаційні деталі команда визначає за evidence. **Size:** L/XL.

### L1 — Каталог вправ і load meaning

- **Мінімальний refactor:** reuse exercise-picker-catalog.ts, training.constants.ts, training.schema.ts, load-accounting-v1.ts, persisted-load-accounting-v1.ts, bodyweight-reference-v2.ts, seed/migration paths і чинні exercise anatomy maps. Спочатку описати поточні payload/snapshot consumers; не замінювати V1.
- **Категоризація:** усі варіанти віджимань (push-up) і присідань (squat) мають використовувати категорію bodyweight. Перевірити кожен чинний variant key та його семантику; не переписувати raw set values чи історичні snapshots заради зміни категорії.
- **Каталог:** додати окремі canonical variants для штангового wrist curl та band-assisted pull-up; чинний dumbbell wrist curl лишається. Для кожного — equipment/category, image candidate/licensing, aliases, side-count/rep semantics, stable key, versioned anatomy mapping. Не змінювати BodyParts3D mesh/assets заради цих вправ.
- **Чотири затверджені категорії:** external weight; cable/bands (одна UI/catalog category із окремою load provenance); bodyweight; assistance. Category визначає exercise catalog на сервері. Прибрати manual resistance selector в program editor і extra-session UI та відхиляти payload, що намагається override catalog. Re-validate template/session writes.
- **Нуль:** explicit numeric 0 — записана load observation; null — не зазначене/недоступне; нестворений/skipped set — відсутній set event/стан виконання. Уникати прирівнювання null до нуля в UI, JSON, accounting, publication, analytics та import/export.
- **Assistance:** показувати signed value ≤ 0 у user entry (0 = без допомоги; більше абсолютне від'ємне значення = більше допомоги/легше; наближення до нуля = менше допомоги/важче; додатні заборонені). Зберігати її як окремий load meaning, не змішувати з external weight або band nominal. Старе positive-magnitude V1 JSON читається через версійний adapter; новий sign не змінює старий persisted JSON in place.
- **Bodyweight:** reuse versioned bodyweightFraction та historical/as-of bodyweight-reference-v2; ефективний внесок = fraction × маса на дату сесії, окремо додається recorded external load. Не вводити ще одну weight model чи owner gate на coefficient; чинні per-exercise factors лишаються bounded estimates, а за потреби нових значень команда бере найближчі variant-specific джерела й документує невизначеність. Missing historical weight лишає effective load unavailable/partial, а не 0.
- **Історичне перенесення meaning:** raw StrengthSet numeric values, provenance, timestamps, set IDs та old snapshots лишаються read-only evidence. Versioned reader interprets: old external→bodyweight як additional weight; old bodyweight→external переносить саме стару added weight в external і не додає historical body mass; band↔external лишає numeric value, але тримає provenance/model distinction. Не вигадувати old→assistance. Якщо current snapshots не дозволяють визначити old meaning однозначно, потребувати explicit per-session transition record/review, а не тихий universal backfill.
- **DB:** по можливості versioned semantic adapter без destructive backfill. Якщо read compatibility вимагає migration, описати окремий additive mapping/version table, reversible/read-only transformation та dry-run report. Виробничий backfill/DDL тут не авторизований.
- **Tests:** API/Prisma accept/reject matrix для 0/null/negative/positive; category cannot be overridden; band vs external separate; bodyweight as-of no leakage; semantically reinterpreted legacy vector; no raw row/snapshot mutation; old reader/current reader compatibility; RIR/per-side normalization; migration checksums on isolated DB.
- **Acceptance:** zero видно як 0 і обліковується як explicit; empty load як unknown; manual category tampering returns validation error; signed assistance ranking correct; band remains nominal—not constant mechanical force; preexisting records render and account under agreed historical rule.
- **Implementation choice:** reuse чинне відокремлення band nominal та assistance meaning; не вимагати додаткового owner gate для coefficient/label/storage details. Де реального measured force немає, assistance kg показувати як user-entered estimate. **Size:** XL.

**CURRENT execution checkpoint:** L1 is locally integrated in `main` as `efe7c0a`. Thirteen focused test files / 208 tests, targeted ESLint, typecheck, and `git diff --check` passed; independent implementation re-audit returned PASS. No DB/schema/migration change was applied. Browser QA and exact-SHA CI remain pending; do not mark final L1 acceptance until required gates complete.

### A1 — Аудит анатомії та каталогу

- **Мінімальний refactor:** лише existing exercise-anatomy-mapping-v3.ts, versioned resolver, catalog, exercise-picker-catalog.ts і fixture validators; не будувати новий registry/framework.
- Перевірити кожну вправу та variant: primary/secondary groups, scientific anatomical names, source quality, movement/equipment variant, exact support у чинній taxonomy, mesh mapping, side semantics, absent regions/fallback і versioned historical snapshots. Відсутні muscle volumes чи approximate mapping документувати як unknown/educational approximation; не вигадувати activation percentages.
- Для нових двох variants додати evidence-backed mapping та image/license/caption. Це окремий каталоговий scope із чіткою version bump; відмова від анатомічних asset changes як частини самого UI redesign лишається.
- **Tests/acceptance:** map key uniqueness, taxonomy membership, renderer hit-test mapping, legacy snapshot resolution, source links per disputed mapping, no missing fallback, bilateral map and user-facing labels. Independent anatomy review на основі source evidence до зміни active mapping.
- **DB/API:** лише versioned exercise mapping snapshot; active taxonomy та raw workout observations не переписувати. Якщо зміна mappings впливає на історичні snapshots, потрібна окрема explicit version compatibility acceptance.
- **Comparator/rollback:** frozen mappings дають той самий mapping output; нові variants перевіряються новими fixtures. Rollback каталогу не ламає читання вже створених entries.
- **Size:** L; частково паралельний з L1 лише при path separation.

**CURRENT execution checkpoint:** A1 code commit `719b361` was cherry-picked into canonical local `main` as `b237282`; audited fixes commit `652773b` was integrated as `4d61b3a`. It adds evidence-limited V1 mappings for band-assisted pull-up (general pull-up transfer; band comparison measured repetitions, not muscle activity) and barbell wrist curl (broad forearm-flexor region transferred from a supinated dumbbell study); no V7 physiology or taxonomy changed. V3 is versioned to `v3.1.0`, with exact v3.0 snapshots still accepted and projected to current qualitative roles without rewriting stored JSON. Legacy unavailable V1 snapshots for these new stable keys remain readable. Two original in-repository SVG illustrations depict the exact variants; no external image/license dependency. User-facing exercise descriptions are narrowed to supported claims. Focused V1/V2/V3 and image suites passed 4 files / 32 tests on candidate and integrated main; targeted ESLint and `git diff --check` passed. The first independent review requested two fixes; both were applied, and the focused independent re-audit returned **PASS**. No database or production state was touched. Exact-SHA CI is pending; the broader audit of every exercise↔taxonomy/mesh mapping remains open, so A1 is **PARTIAL**.

**A1 focused mapping inventory (2026-12-03):** read-only review found a concrete V1/V3 role divergence: V1 makes the broad pectoralis target primary, clavicular-head association partial/non-exclusive, and anterior deltoid secondary for incline dumbbell press, while V3 assigns the clavicular head and anterior deltoid primary roles; V1 leaves row targets role-unspecified where grip/path are not recorded, while V3 marks latissimus/middle-trapezius/rhomboid groups primary. Registry inventory: 52 canonical keys in V3, 15 V1 evidence-linked entries, 5 V2 entries; 32 V3 keys lack a per-exercise evidence link in V1/V2. This is a traceability/semantics conflict, not proof every V3 assignment is anatomically false; no blanket role conversion is authorized by this audit. Manifest inventory was structurally consistent (20 groups, 75 coverage rows, 152 selectable mesh identities, 54 source concepts plus 4 authored geometries, no duplicate/unknown IDs), but mesh anatomy boundaries were not visually validated. A stale `tests/body-map-catalog-v2.test.ts` registry expectation was confirmed failing at 13 vs actual 15; one-line fix `a29e189` is now integrated, the focused suite passes 7/7, ESLint/diff-check pass, and independent code audit is PASS. No anatomy asset, taxonomy, physiology, analytics contract, or persistence changed. A1 remains **PARTIAL** pending evidence disposition for V1/V3 semantics, the 32 V3-only keys, and visual surface validation.
### H1 — History optimization та вузький UI cleanup

- **Мінімальний refactor:** до змін зафіксувати client request waterfall, query count/durations, DB query plans, server response time, payload bytes, hydration/render time, model reads і page transitions. Залишити chart-range loader окремим від table paging.
- **Feature pagination:** 10 рядків table на сторінку, URL page parameter та stable browser Back/Forward/reload. API має пагінувати об'єднаний набір унікальних date keys від health daily rows **і training-only rows** серверно, deterministic date/id ordering, count/hasNext metadata. Не брати 10 health rows, а після цього окремо додавати необмежені training dates — це дає неправильні page boundaries. Server-fetch тільки health/sleep/HR/training details для date keys поточної сторінки.
- Перша/остання/попередня/наступна і найближчі номери сторінок; out-of-range redirects або явний empty state; page reset при зміні filter/range; URL state збережений при відкритті/закритті detail. Charts отримують той самий обраний date range як раніше і не залежать від table page; не дублювати whole-history payload заради першої сторінки.
- **Root cause:** наявний клієнт перебирає limit=100 по all-history; це конкретний over-fetch pattern. Першопричина всього повільного завантаження ще невідома. Порівняти before/after на контрольному профілі/fixture, без health data в зовнішні сервіси.
- **UI-only removals:** прибрати точний текст «Графіки й таблиця синхронізовані»; прибрати з Dashboard тільки Status sync event/Not tracked/пояснення та порожній gap, не sync logic. У workout details прибрати feed-observed текст і його порожні/true стани, дубль event count/duration block та resting-HR avg/max/min block. Зберегти первинні HR samples, workout duration, calories, API та model consumption. Інший copy не чіпати.
- **Tests/comparator:** pagination mixed days, empty health day with workout, empty workout-only date, stable sort ties, exact 10/page, first/last, invalid/out-of-range, reload/back/forward, range changes, chart scope unaffected, profile ownership, payload scaling. UI snapshots exact targeted deletion and absence; behavior comparator підтверджує metrics/API незмінені.
- **Acceptance:** table response має максимум 10 displayed day keys плюс потрібні метадані; кількість history pages не пропорційна кількості HTTP запитів на всі 100-date chunks; charts мають ту саму selected-range data. Route latency/payload/request count порівнюються baseline; команда задає локальну p95 ціль після виміру й обґрунтовує її fixture-ом, без нового owner gate.
- **Size:** L для API+UI; UI-only removals S.

**CURRENT H1 implementation checkpoint (2026-12-03):** commit `7695769` locally integrates server pagination for the unified unique-date union and keeps the selected-range chart endpoint independent. The focused suite passed 9 files / 62 tests. A real-browser preview at 360/390/768/1280 px showed no page-width overflow or browser errors; visible and hidden-detail states were captured. Independent code audit returned PASS for hidden-only dates/privacy, unknown duration, provenance, stale chart/page races and failure handling. Exact-SHA CI is pending; H1 remains PARTIAL. QA screenshots/report remain untracked in the task-owned H1 worktree and are not part of the code commit.

**H1 initial before/after evidence (2026-12-03):** exact pre-H1 `054f128` vs `416d663`, same disposable PostgreSQL 17 fixture and synthetic profile (365 daily rows, 53 workouts, 730 HR, 365 resting-HR samples), 7 warmed Playwright Chromium trials at 1280×900. Displayed rows were 365→10 and decoded API bodies 523,540→105,627 bytes (-79.82%); PostgreSQL calls 214→210 median and aggregate SQL execution 14.43→11.86ms. The all-range page-ready result was slower in local development (median 1,762→2,147ms, p95 1,926→2,789ms); baseline required an extra click from its initial 30-day view, so this is not a pure server comparison. H1 issued 20 requests vs 17, including ten single-date work-interval requests. These synthetic results identified request fan-out for a selected page; no stable latency, production p95, or incident-causality claim is made. Pure hydration CPU was not isolated.

**H1 selected-page work-interval batching checkpoint (2026-12-03):** candidate `047bc2e0b00a8ea38251386a017798d502a28627` was independently audited **PASS** and integrated as `7252a054c9d707f013da84bf563fa95d462affc4`. Existing `?date=` remains supported; the History page sends one profile-scoped `?dates=` request for at most 10 unique page dates, reusing the existing route/repository and preserving abort/error/race handling. On exact canonical main, four focused files passed **43/43** tests and changed-file ESLint passed. `tsc --noEmit` still fails only on checkout-wide missing Better Auth modules and generated `RouteContext` errors; no H1 file is reported. The paired before/after measurement compares exact `416d663` and `047bc2e` using the same reconstructed synthetic fixture, 7 warmed trials/state. API requests/page fell 18→9, work-interval GETs 10→1, DB statements/page 168→123; p50 History TTFB was 88.5→91.9ms, total SQL execution 7.726→6.811ms, and page-ready 1,486→1,338ms (p95 1,809→1,823ms). FCP p50 was 112→116ms. Thus request and DB-call fan-out fell, while latency/FCP are mixed/noisy and do not show stable end-user speedup. The paired fixture has 0 work intervals; comparison metrics should not be equated to the earlier fixture's payload totals because its scalar seeds were reconstructed. Independent artifact audit recomputed raw percentiles and returned PASS. H1 remains **PARTIAL** pending remaining browser acceptance/reload coverage and exact-SHA CI; synthetic artifacts are stored outside the app source commit under `bodycast-history-batch-baseline-9dbc17c/artifacts/history-batch-benchmark-20261203/`.
### P1 — HealthSync Profile preferences

**CURRENT execution checkpoint:** implementation commit `3782b83` is fast-forward integrated into local `main`. Focused unit tests passed (6 files / 38 tests), `npm run typecheck`, targeted ESLint, `git diff --check`, and Prisma schema validation passed; a real browser preview confirmed 13 working switches, profile PATCH behavior, keyboard focus, reduced motion, and no overflow at 360/390/768/1280 px. Independent implementation audit and focused CSS re-audit returned PASS. The migration source is additive and has **not** been applied to any database. Exact-SHA CI is pending; this is not final P1 acceptance until that gate is completed.

- **Мінімальний refactor:** reuse Profile principal/repository/API/Zod schema і settings patterns; не торкати HealthSync ingestion.
- Додати profile-owned object з 13 boolean keys: weight, body fat %, calories, protein, fat, carbs, steps, walking speed, walking distance, training minutes, sleep duration, resting HR, plus watch-for-strength-training. Зберігати через profile principal, не приймати довільний profileId з body. Strict schema normalizes default values; один additive JSONB column із typed Zod validation — рекомендований найменший DB contract, якщо поточний PostgreSQL/Prisma style це підтримує; інакше typed columns без зміни поведінки.
- Default усіх прапорців має лишити чинну поведінку: нічого не фільтрується. Settings UI ясно каже, що перемикачі збережені як майбутні вподобання та поки не змінюють імпорт/дашборд/історію. Перемикачі не підключати до HealthSync, incoming data filters, dashboard, history, V7, Unified, Energy, Forecast, Goal чи Garmin matching.
- Телефон Андріяни, повне personalization і hide disabled metrics — окремий deferred backlog item.
- **Tests/acceptance:** migration defaults and existing profiles, all 13 round-trip, partial update preserves other keys, strict unknown key rejection, profile ID spoof rejected, isolation; static verification no consumers outside settings API. Test DB only.
- **Comparator/rollback:** legacy profile read normalizes same default; API response backward compatible. Rollback UI/API keeps data inert; migration additive.
- **Size:** M.

## 7. Наукові рішення та межі

| Тема | Рекомендація | Обмеження та approval |
|---|---|---|
| InBody/BIA | Weight і BF% — два виміряні поля; FM/FFM — derived. Додатковий reference signal має measurement error, provenance, as-of semantics та bounded uncertainty. | Висока test-retest reliability не усуває systematic/individual disagreement with DXA; hydration, protocol, device/software та population важливі. 2024 InBody 770 study (n=14) повідомляє добру repeatability, але bias проти DXA; [Tinsley et al. 2024](https://pubmed.ncbi.nlm.nih.gov/39691170/), [full text](https://www.frontiersin.org/journals/nutrition/articles/10.3389/fnut.2024.1491931/full). [Potter et al. 2022](https://nutrition.bmj.com/content/early/2022/11/01/bmjnph-2022-000512) має sample-specific correction, не універсальний coefficient. [Measurement standards 2026](https://ajcn.nutrition.org/article/S0002-9165%25252826%25252900092-4/fulltext) підкреслюють device/protocol/population/reference context. Owner approved the uncertainty-aware reference contract on 2026-12-02; technical coefficients/storage/thresholds команда визначає з evidence. |
| Bodyweight exercises | Reuse existing versioned bodyweightFraction × historical as-of body mass + separately recorded added load; missing mass yields unavailable/partial effective load. | Це bounded per-exercise estimate, не універсальна біомеханіка чи особисте вимірювання. Для variant-specific factors спиратися на [Suprak et al.](https://pubmed.ncbi.nlm.nih.gov/20179649/) та чинні V1 catalog values; коефіцієнти/вимірювальні пороги визначає команда з evidence, без окремого owner gate. |
| Band vs assistance | Band nominal resistance зберігається окремо від measured external load; signed assistance — окреме значення зі своєю provenance. Не конвертувати nominal band label у постійну force. | Сила залежить від elongation/phase/length, і виміряна поведінка може відрізнятися від заявленої: [TheraBand mechanical evaluation](https://pubmed.ncbi.nlm.nih.gov/36649724/), [elastic band force study](https://pmc.ncbi.nlm.nih.gov/articles/PMC13107779/). Значення -30 кг — user-entered estimate unless actual force instrumentation is documented. |
| Logged performance | Зіставляти exact exercise variant, actual recorded load/reps, set context, bodyweight/assist meaning, chronology, coverage і uncertainty. Називати висновок зміною recorded performance, не muscle growth. RIR — self-report context, не точний sensor. | RIR quantification має обмеження, а ефект навантаження залежить від цілі адаптації; не виводити hypertrophy з щоденника. Див. [Methods for controlling/reporting proximity to failure](https://doi.org/10.1007/s40279-022-01667-2), [ACSM overview of reviews](https://doi.org/10.1249/mss.0000000000003897). Якщо команда змінює assessment rule, thresholds/versioned vectors вона обґрунтовує сама з evidence. |
| Logged-set pace | Сортувати достовірні live completedAt; брати додатні сусідні timestamp intervals; поділити список інтервалів навпіл і рахувати середнє окремо. | Це темп між записаними завершеннями підходів; він може включати виконання, відпочинок і внесення. Це не фактична тривалість виконання сету. Ретроспективним/безчасовим сетам значення не виводити. |
| Anatomy | Stable anatomy region/mapping + cited anatomy/exercise-variant sources; primary/secondary labels only where substantiated. | Без activation %, muscle dose, growth outcome чи нової taxonomy. Mapping changes versioned; historical meanings remain readable. |

## 8. Database, migration, comparator і release gates

| Область | Очікуваний DB/API вплив | Integrity gate |
|---|---|---|
| T1 — Session UI/remove/ordering | Спершу перевірити dynamic-session semantics і plannedSets: 0; далі reuse чинного delete для вправ без сетів та сумісного update для вправ із сетами. Новий omission field не планувати. | FK/cascade review; dynamic-session/zero-target contract; program snapshot immutability; no set loss; stale revision conflict. |
| T2 — Timeout/pace | Нових timestamp, duration, idle state чи timer fields не потрібно. Empty expiry читає webStartedAt, fallback createdAt; existing worker та session/set operations. | Atomic writer-vs-delete serialization; expiry retry/idempotency; empty session row відсутній після видалення; recorded sets збережені. |
| M1 — Model lifecycle | Persistent model-job state/worker не є наперед прийнятим. Додавати одну вузьку persistent request тільки якщо lock/status/worker review доведе lifecycle gap. | Cross-tab dedupe; browser close/process restart; finite retry/error state; source generation/currentness/CAS publication. |
| T3 — Historical/no-sync | Manual retrospective entryMode + date-only trainingLocalDate. Reuse existing UNMATCHED/manual matching transition для no-sync; нова disposition чи timestamp лише за доведеного consumer ambiguity. | Profile-local date; не підміняти event timestamp; no auto-Garmin link; undo не пошкоджує source history. |
| I1 — InBody | Additive profile-owned measurement persistence за схваленим uncertainty-aware reference contract; daily health rows не змінювати. | FK/profile isolation; as-of only; no future leakage; snapshots/readers; isolated test DB. |
| L1 — Load meaning | Prefer existing versioned V1 adapter та V2 bodyweight reference; no raw rewrite/backfill. Additive metadata тільки якщо доведена несумісність. | Legacy and current reader parity; 0 vs null vs missing; provenance; isolated migration only if required. |
| H1 — History page | Query/API response metadata для об'єднаних day keys; table paging окремо від chart range. | Stable order/date count; training-only days; profile isolation; bounded page payload. |
| P1 — HealthSync prefs | Reuse existing Profile storage conventions; additive settings contract мінімального розміру, defaults inert. | Existing profiles preserve current behavior; strict profile-scoped writes; no ingestion consumers. |
| B2 — BodyMap UI | No schema/API/taxonomy/analytics contract change for 10A/10B. Browser HTTP cache uses existing versioned asset URLs/headers where valid. | Preserve selection URL, anatomy fixture, analytics DTO, fallback; visual baseline separate from frozen comparator. |

Для кожної майбутньої migration: Prisma validation та integration виконувати лише на окремій localhost *_test database; зафіксувати schema checksum, read/rollback compatibility, row counts і invariants. Не використовувати production credentials або health records у зовнішньому service. Production DDL/backfill/replay потребують окремої письмової owner authorization після review конкретного migration artifact та dry-run results. Це не є дозволом виконувати DDL у межах поточного планування.

Comparator gates за типом:

1. **Refactor checkpoint:** exact frozen baseline behavior для нецільових входів, API DTO, snapshots, side effects, IDs/fingerprints/timezone/null semantics. Новий product output ще не включати.
2. **Feature checkpoint:** додати окремий intentional expected-output contract/fixture; зберегти стару frozen baseline незмінною. Вказати, які поля змінюються і чому.
3. **Visual feature checkpoint:** B2 feature screenshot/interaction fixtures створити після B1 panel/content disposition та Stage 10A no-change/no-stage; концепцію схвалено 2026-12-02. Не перезаписувати прийняті Stage 1B captures як ніби вони новий baseline.

## 9. Backlog, складність і блокери

### Збережений refactoring backlog

Статуси кожної канонічної стадії наведені в §4; ця таблиця не закриває жодної невиконаної стадії.

- **P0 — DONE:** формальний cumulative Phase 1 independent PASS існує й записаний у canonical ledger на exact `62c9c59`; no rerun required.
- **Stage 2 — Activity cycle: DEFERRED.** Це незалежна незавершена робота Master Plan. Не є передумовою M1, H1, P1, T1–T3, L1 чи B2.
- **Stage 10A: AUDITED NO-CHANGE/NO-STAGE for the B2 prerequisite at main `61e241d`; all remaining canonical Stage 10A work stays deferred in backlog.** Other Stages 3, 4A–4C, 5, 6A–6B, 7A, 8A–8B, 9A, 11A–11B: PARTIAL/CONDITIONAL only in §4 scope; remaining work is not complete.
- **Stages 7B та 9B: N/A** для поточних продуктових задач; повні Master Plan items залишаються в canonical backlog, не оголошуються завершеними.
- **Stage 10B: CONCEPT APPROVED (2026-12-02); design iteration follows** the audited Stage 10A no-change/no-stage and separate feature baseline; final visual design approval remains pending.
- **Stages 12A–12B: DEFERRED** residual release inventory/follow-up, поза звичайними локальними feature blocks.
- **Stage 13: DEFERRED** final architecture/docs synchronization; пов'язані docs оновлюються раніше у stage checkpoint, якщо їх змінюють.

Інший окремий backlog:

- Повна персоналізація HealthSync: використовувати 13 settings для ingestion/display/model consumers; питання телефонної інтеграції, фільтрації та приховування метрик потребує окремого продуктового scope.
- Масштабне оновлення 3D anatomical assets, mesh replacement, taxonomy redesign, нові muscle-dose/activation contracts; це не частина B2.
- Переписування physics/model formulas, Active Energy contract чи старих snapshots без відтвореного regression.
- Автоматичне виправлення історичних тренувань за невідомими timestamps/load meanings; retrospective timestamp inference.
- Загальний workflow engine, власний asset service worker/cache/database layer або загальний UI component framework без доведеної потреби.
- Повний повтор CI/CD, comparator/coverage setup та Blue-Green/VPS rehearsal для звичайної feature поставки.
- Cleanup інших текстів/екранів поза прямо переліченим scope.
- Production migrations, replay/backfill, model re-publication або deployment без окремого дозволу.

### Розмір і критичний шлях

| ID | Оцінка | Чому |
|---|---|---|
| P0 | S | Один read-only cumulative evidence audit і запис verdict. |
| M1 | M–XL | Найвищий пріоритет; обсяг залежить від відтвореної причини та наявності durable model lifecycle. |
| T1 | M | UI, snapshot contract і data-preserving завершення вправи. |
| T2 | M | Існуючі timestamps/worker, expiry race і derived pace; без нової схеми таймера. |
| T3 | L | Historical session UI, separate local-date semantics та matching compatibility. |
| B1 | L | Доказовий raw-set/comparability review і versioned analytics vectors. |
 | B2 | L–XL | Audited 10A no-change/no-stage plus approved responsive redesign, browser QA та виміряні performance/cache changes. |
| I1 | L–XL | Additive source persistence та versioned model consumers за схваленим science contract. |
| L1 | XL | Catalog/load semantics, API/UI/history adapter і snapshot compatibility. |
| A1 | L | Variant-specific mapping evidence та catalog/image review; окремо від B2 presentation. |
| H1 | L; UI-only S | History API/paging і charts independence; copy removals мають вузький surface. |
| P1 | M | Profile preference storage/API/form ізольовано від ingestion. |

**Пріоритет і залежності:** P0 Phase 1 readiness уже прийнята, тому M1 — перший execution block і найвищий пріоритет: причинна діагностика моделі та Active Energy не відкладається до завершення Training, catalog або BodyMap. Паралельно дозволені незалежні H1 History optimization/перелічений UI cleanup і P1 Profile preferences; M1 та ці blocks не утворюють послідовного ланцюга. Read-only A1 та I1 discovery можуть іти паралельно за path ownership. T1/T2/T3/L1 мають лише локальні data/lifecycle залежності. B1 використовує T2 pace тільки для sessions із достатніми timestamps; L1 потрібен тільки якщо конкретний analytics consumer змінює load meaning. I1 науковий контракт схвалено 2026-12-02; implementation використовує лише датований reference з невизначеністю та можливим майбутнім впливом від measuredOn. B2 Stage 10A має audited no-change/no-stage disposition; 10B очікує лише окремий feature baseline. Performance thresholds та інші технічні параметри визначає команда з baseline evidence.

### Product owner decisions and approvals

1. **B2 — BodyMap UI/UX:** §2.2 desktop/mobile concept APPROVED 2026-12-02. Stage 10A audited no-change/no-stage; the final visual design still needs owner approval before final acceptance/integration.
2. **I1 — InBody calibration — APPROVED 2026-12-02:** власник обрав uncertainty-aware reference: InBody є датованим, device-specific сигналом із явною невизначеністю; жодної універсальної поправки, hard override домашньої серії чи переписування минулих snapshots. Можливий лише майбутній вплив від `measuredOn`. Команда визначає коефіцієнти, uncertainty thresholds і реалізацію за evidence.

Це єдине незакрите product design approval у поточному плані. Рішення про timer, tempo statistic, bodyweightFraction reuse, worker/job mechanics, UI performance measurements, local thresholds, DB implementation details та API adapters належать команді й документуються з підставами.

## 10. Checklist покриття вимог

| Вимога | Блок |
|---|---|
| Сесія за програмою/без програми: додати, переставити, без зміни template | T1 |
| Безпечне завершення вправи з already-recorded set data без каскадного delete | T1 |
| Program drag/touch/keyboard, arrows, size/color | T1 |
| Прибрати видиму program version | T1 |
| 30 хв незалежно від браузера; empty session delete від старту; правильний end timestamp/race | T2 |
| Прибрати ручне rest entry; не трактувати pace як set duration | T2/B1 |
| Середній completion interval першої/другої половини; retrospective timestamps unknown | T2/B1 |
| Ручний training backfill з вибраною датою і без вигаданого часу/data | T3 |
| Позначити no-sync та late Garmin review lifecycle із чинними matching states | T3 |
| Active Energy invalidation/recomputation causal evidence | M1 |
| Model recalc browser-independent status/dedupe/retry/publication та diagnostics block/spinner | M1 |
| InBody only relevant metrics, uncertainty, source, snapshots, as-of | I1 |
| Два exercise variants, mapping/image/category | L1/A1 |
| Four categories, catalog authority, zero/null, signed assistance, BW reference, history meaning adapter | L1 |
| Muscle logged-performance cases, uncertainty, visible exercise control | B1 |
| Audit every exercise↔taxonomy/muscle mesh, no activation percentages | A1 |
| Stage 10A audited no-change/no-stage + full responsive BodyMap redesign/FPS/memory/cache; assets/contracts unchanged | B2 |
| Dashboard status block removed; sync behavior intact | H1 |
| History latency root cause/measured server pagination/chart independence | H1 |
| Exact History copy cleanup and primary HR/model preserved | H1 |
| 13 profile-only preferences inert/default safe | P1 |
| Phase 1 accepted/reused without broad rerun; production operations remain unauthorized | P0; §§1, 4, 8 |

## 11. План прийнятої перевірки та звітування

Перед наступними execution blocks та фінальним прийманням:

- повторити Stage 0 перед блоком та актуалізувати P0 facts з canonical main SHA і ledger; фінальний Phase 1 cumulative audit використати як одноразову readiness evidence;
- для кожного блока підписати exact file allowlist, current baseline ID, comparator tests, owner decision dependencies, isolated DB need and rollback point;
- до зміни поведінки створити expected feature contracts окремо від frozen refactor comparator;
- для UI acceptance пройти 360/390/768/1280 px у реальному браузері, з keyboard/touch, focus, contrast, reduced motion, localization і loading/error/empty states;
- після виправлень незалежний read-only auditor перевіряє повний exact diff/tree та re-audit конкретних findings;
- exact-SHA CI результат фіксується посиланням/логом; вже прийняті broad Phase 1 gates не переінсценовувати без нового ризику;
- Master Plan та ledger оновлювати тільки до фактично прийнятого статусу й evidence.

## 12. Self-review перед незалежним аудитом

- Scope включає всі продуктові вимоги з початкового attachment та owner amendment; BodyMap redesign включений як B2 / Stage 10B.
- Stage 10A не є автоматичною вимогою створити refactor: characterization, Stage 0 baseline і measured-benefit gate визначають extraction або audited no-change/no-stage; при extraction той самий checkpoint оновлює зачеплені architecture docs.
- Canonical current main/ledger, Phase 1 accepted evidence, narrow current-main Stage 1B delta, and recorded final cumulative audit PASS are separated; no broad Phase 1 rerun is planned.
- Stage 2 and every Stage 0–13 entry have explicit disposition; unfinished stages remain in the canonical backlog.
- P0 Phase 1 readiness is formally accepted. M1 is the first execution priority; independent H1 History/UI cleanup and P1 Profile preferences proceed in parallel under path ownership.
- T2 has no Start set action, timer workflow, new timing fields, or hidden completed empty workout; pace is explicitly a completion interval that may include rest.
- У документі явно відокремлені підтверджені стани від user-reported symptoms і невстановлених root causes.
- Дані/версії/профільна ізоляція/null-vs-zero/timestamps/queue ownership описані як contracts.
- InBody uncertainty-aware reference science decision is approved (2026-12-02); coefficients, bodyweightFraction, technical thresholds and routine performance choices are assigned to the team with evidence.
- Frozen comparator залишається незмінним; продуктова відмінність BodyMap/D analytics має окремі expected outputs.
- В усіх блоках є scope, minimal refactor, invariants, API/DB/UI, tests-to-run-later, comparator, measurable acceptance, audit, Git/rollback, size/deps.
- Execution is authorized by the active goal. Production DB/DDL, replay/backfill/restore/deployment remain unauthorized; B2 concept and I1 science approach are approved and recorded, while B2 final visual design approval remains pending; all unfinished Master Plan stages remain in backlog.

## 13. Незалежний read-only аудит

**Історія focused independent read-only audit — 2026-12-02.** Попередній audit плану пройшов; повторний audit виявив і допоміг виправити два plan gaps (L1 bodyweight для push-up/squat variants; T1 dynamic-session/`plannedSets: 0`) та точність worktree status. Focused plan re-audit завершився **PASS**: ID, stage dispositions, Stage 1B scoped reuse, pace/empty-session rules, owner gates і 10A/10B межі узгоджені. Окремо P0 cumulative Phase 1 audit завершився **PASS** на exact `62c9c59` (reviewer thread `01a2302a-f2f9-7713-a266-ef7b4cb6ab12`, message `msg_0eda657da3aaad96016b0fc3936ddc87d295a3d9b604fc6d6f`) після closure cleanup gate; цей verdict внесений до canonical ledger і Master Plan. Аудитори не редагували код і не запускали тести.

**Історія A1 focused implementation re-audit — 2026-12-03.** Незалежний reviewer перевірив commit `719b361` і знайшов дві конкретні проблеми: раніше валідні `unregistered-stable-key` V1 snapshots для двох щойно відображених canonical keys відхилялися, а band-assisted pull-up SVG не показував чітко хват/якір стрічки. Fix `652773b` додав вузький compatibility allowlist, snapshot immutability та combined BodyMap projection tests, і перемалював хват/якір. На виправлений exact diff reviewer повернув **PASS**. Read-only reviewer не редагував файли й не запускав тести. Перевірка не була повним аудитом усіх exercise↔taxonomy/mesh mapping-ів; це лишається відкритою частиною A1.

**Історія T1 focused implementation re-audit — 2026-12-03.** Незалежний reviewer перевірив T1 diff і відповідні persistence boundaries: зміна приховує лише видиму версію програми, а лічильник вправ залишається; session reorder має authenticated profile і complete-permutation validation; recorded-set deletion блокується, а `plannedSets: 0` в dynamic session не переписується. Audit знайшов, що session Earlier/Later controls мали 37.6 px target. Commit `112db92` додав scoped 44 px minimum і UI regression assertion. Re-audit exact fix завершився **PASS**; reviewer був read-only та не запускав тести.


**Focused plan re-audit — 2026-12-03:** independent read-only review of exact 4f35d1f returned **PASS** for the B1 completion-interval pace wording/half matching, the T3 zero-set draft and atomic first-set semantics, and separation from T2 live timeout/KISS constraints. No edits or tests were made by the reviewer.
