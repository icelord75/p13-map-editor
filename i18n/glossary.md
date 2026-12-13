# Glossary RU → EN for the editor interface

Audience: Honda tuners who know OBD1 (P28/P30/P72), Crome, Hondata and Neptune terminology. Use their words, short and plain. US spelling. Russian docs in `docs/` stay in Russian: keep the link and mark it "(RU)".

## Engine and ECU

| RU | EN |
|---|---|
| ЭБУ | ECU |
| прошивка, ROM, образ | ROM (the file: "ROM image", "bin") |
| плата, вариант платы, номер варианта | board, board variant, variant number |
| эталон | reference ROM / reference |
| сток, стоковый | stock |
| патч кода | code patch |
| паспорт ROM | ROM passport |
| проверка контрольной суммы, сумма | checksum check, checksum |
| низкие кулачки / высокие кулачки | low cam / high cam |
| карта, таблица | map, table |
| столбцы / строки | columns / rows |
| ось оборотов / нагрузки | RPM axis / load axis |
| нагрузка (MAP) | load (MAP) |
| обороты, об/мин | RPM, rpm |
| холостой ход, ХХ | idle |
| регулятор ХХ, клапан EACV | idle air control valve (EACV) |
| зажигание (угол) | ignition timing |
| угол опережения | ignition advance |
| снижение угла, откат угла | timing retard |
| коррекция угла | timing correction |
| детонация | knock |
| впрыск, длительность впрыска | injection, injector pulse width |
| базовая длительность | base pulse width |
| форсунка | injector |
| фаза впрыска | injection phase |
| прогревочное обогащение | warm-up enrichment |
| пусковое обогащение | cranking enrichment |
| послепусковая фаза / добавка | after-start phase / after-start enrichment |
| переходные режимы, ускорительная добавка | transient, acceleration enrichment |
| отсечка (топлива) | fuel cut |
| торможение двигателем | engine braking (deceleration) |
| ограничитель оборотов | rev limiter |
| ограничитель скорости | speed limiter |
| барокоррекция | barometric correction |
| лямбда, обратная связь по O2 | O2 (lambda), closed loop / O2 feedback |
| обучение смеси | fuel trim learning |
| коррекция топлива | fuel trim |
| множитель топлива | fuel multiplier |
| смесь бедная / богатая | lean / rich mixture |
| антизаглохание | anti-stall |
| давление | pressure |
| ДПДЗ / TPS, дроссель | TPS, throttle |
| датчики: ECT, IAT, MAP, VSS, CKP, CYP, TDC | keep as is |
| ELD (нагрузка генератора) | ELD (electrical load detector) |
| генератор | alternator |
| стартер, пуск, прокрутка | starter, start, cranking |
| прогретый мотор | warm engine |
| коробка, передача | transmission (gearbox), gear |
| сцепление, тормоз, газ, руль | clutch, brake, throttle, steering |
| кондиционер, фары, обогрев стекла | A/C, headlights, rear defroster |
| вентилятор радиатора | radiator fan |
| бензонасос, подкачка насоса | fuel pump, fuel pump prime |
| клапан EGR | EGR valve |
| лампа Check Engine, CEL | Check Engine light (CEL) |
| TCS | TCS (traction control) |

## Diagnostics

| RU | EN |
|---|---|
| код неисправности, ошибка | trouble code (DTC), fault |
| неисправность | fault |
| симулятор неисправностей | fault simulator |
| подтверждение кода | code confirmation |
| запрос (кода) | request (pending code) |
| снимок условий | freeze frame |
| текущие / сохранённые коды | current / stored codes |
| сброс кодов | clear codes |
| маска кодов | code mask |
| аварийный режим, подстановка | failsafe, substitute value |
| опрос | poll |

## Firmware and emulator

| RU | EN |
|---|---|
| байт, слово, бит, флаг | byte, word, bit, flag |
| адрес | address |
| порог, верхний / нижний порог | threshold, upper / lower threshold |
| гистерезис | hysteresis |
| таймер, счётчик | timer, counter |
| медленный шаг, медленный тик | slow tick |
| тик | tick |
| прерывание | interrupt |
| ветка | branch |
| переход | jump (in code), transition (in a process) |
| эмулятор, стенд | emulator, bench |
| один шаг | single step |
| журнал | log |
| подтверждено кодом | confirmed in code |
| подтверждено стробоскопом | confirmed with a timing light |
| вероятно | probably |
| пересчёт | converted value |
| сырое значение | raw value |
| исходное (значение) | original |
| изменённые | modified |
| отличия от эталона | differs from reference |

## Style

- Keep every `{0}`, `{1}` placeholder, HTML tag, attribute, class name, hex address (0x63F8, 63F8, 216.1), port/bit notation and code identifier exactly as in the source.
- Translate the text of `title="…"` attributes, but not other attributes.
- Units: км/ч → km/h, об/мин → rpm, кПа → kPa, В → V, мс → ms, с → s, °C stays, % stays, КБ → KB.
- Decimal comma → decimal point in fixed numbers. Russian quotes «…» → "…" (inside HTML attributes use ' or &quot;). Russian em dash "—" → use a comma, colon or a sentence break; keep "—" only where the source uses it as a placeholder for "no value".
- Buttons and tabs: short imperative or noun ("Clear all", "Single poll", "Passport").
- Short fragments that are glued to a number or another fragment in code: translate so the glued result reads correctly in English (see the code context).
