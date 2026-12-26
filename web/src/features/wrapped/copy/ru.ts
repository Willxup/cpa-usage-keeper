import { compactLatin, dateIn, dollars, integer, type ReviewCopy } from './types';

const rules = new Intl.PluralRules('ru');
const plural = (count: number, one: string, few: string, many: string) => {
  const rule = rules.select(Math.round(count));
  return rule === 'one' ? one : rule === 'few' ? few : many;
};
const days = (count: number) => `${count} ${plural(count, 'день', 'дня', 'дней')}`;
const requests = (count: number) => `${integer(count)} ${plural(count, 'запрос', 'запроса', 'запросов')}`;
const minutes = (count: number) => `${Math.floor(count)} ${plural(Math.floor(count), 'минуту', 'минуты', 'минут')}`;
const tokens = (value: number) => { const { value: number, unit } = compactLatin(value); return number + unit; };
const month = dateIn('ru-RU', { month: 'long' });

export const ru: ReviewCopy = {
  script: 'hans',
  separator: ', ',
  compact: compactLatin,
  date: dateIn('ru-RU', { month: 'long', day: 'numeric' }),
  month: (value) => month(`${value}-01`).slice(0, 3),
  pages: {
    total: 'Всего', days: 'Дни', hours: 'Часы', lead: 'Лидер', models: 'Все модели', tools: 'Инструменты', reading: 'Чтение и запись', cache: 'Кэш', cost: 'Стоимость', quota: 'Лимиты',
    parallel: 'Параллельно', wait: 'Долгий ответ', session: 'Длинная сессия', rings: 'Кольца', title: 'Титул', summary: 'Итоги',
  },
  honors: {
    perpetual: { name: 'Вечный двигатель', why: (count) => `${days(count)} без перерыва` },
    rookie: { name: 'Новичок-отличник', why: (count) => `${days(count)} без единого пропуска` },
    night: { name: 'Ночной пилот', why: (percent) => `${percent}% запросов после полуночи` },
    early: { name: 'Ранняя пташка', why: (percent) => `${percent}% запросов с 5 до 9 утра` },
    weekend: { name: 'Воин выходных', why: (percent) => `${percent}% запросов в выходные` },
    office: { name: 'С девяти до шести', why: (percent) => `${percent}% запросов в рабочие часы` },
    devoted: { name: 'Однолюб', why: (percent, model) => `${percent}% досталось ${model}` },
    balanced: { name: 'Дипломат', why: (percent) => `Три семейства моделей, у каждого от ${percent}%` },
    volcano: { name: 'Вулкан', why: (times) => `Пиковый день — в ${Math.round(times)} раз выше обычного` },
    rocket: { name: 'Ракета', why: (times) => `Последние 30 дней — ×${times.toFixed(1)} к обычному` },
    octopus: { name: 'Осьминог', why: (count) => `${requests(count)} одновременно` },
    crusher: { name: 'Гроза лимитов', why: (count) => `Лимит исчерпан ${count} ${plural(count, 'раз', 'раза', 'раз')}` },
    marathon: { name: 'Марафонец', why: (count) => `${requests(count)} в одной сессии` },
    patient: { name: 'Мастер терпения', why: (count) => `Один ответ занял ${minutes(count)}` },
    throttle: { name: 'Полный газ', why: (percent) => `${percent}% токенов на двух высших уровнях` },
    recycler: { name: 'Мастер кэша', why: (percent) => `${percent}% взято из кэша` },
    thrifty: { name: 'Бережливый', why: (price) => `Всего $${price.toFixed(2)} за миллион токенов` },
    bookworm: { name: 'Книжный червь', why: (ratio) => `На 1 написанный токен — ${integer(ratio)} прочитанных` },
    chatterbox: { name: 'Болтун', why: (count) => `Модели написали ${tokens(count)} токенов` },
    toolsmith: { name: 'Мастеровой', why: (count) => `Инструментов подключено: ${count}` },
    collector: { name: 'Коллекционер', why: (count) => `Моделей опробовано: ${count}` },
    patron: { name: 'Щедрая душа', why: (amount) => `Около ${dollars(amount)} по ценам API` },
    whale: { name: 'Кит', why: (count) => `Проглочено ${tokens(count)} токенов` },
    chronicler: { name: 'Летописец', why: (count) => `${days(count)} в летописи` },
  },
  controls: {
    open: 'Итоги года', close: 'Закрыть', loading: 'Собираем ваш год…', failed: 'Не удалось загрузить итоги года', retry: 'Повторить', empty: 'В этом году ещё нет данных',
    start: 'Начать', startWithSound: 'Со звуком', previous: 'Предыдущая страница', next: 'Следующая страница', play: 'Воспроизвести', pause: 'Пауза', soundOn: 'Включить звук', soundOff: 'Выключить звук',
    fullscreen: 'Во весь экран', pages: 'Выбрать страницу', page: (index, name) => `Страница ${index}, ${name}`,
    save: 'Сохранить', listen: 'Послушать год', replay: 'Сначала', landscape: 'Альбомная', portrait: 'Книжная', showCost: 'Показать сумму', download: 'Скачать PNG', back: 'Назад',
  },
  cover: (from, to) => `Итоги года · ${from} – ${to}`,
  total: (count) => `${requests(count)} за год`,
  days: { caption: (count) => plural(count, 'день вместе', 'дня вместе', 'дней вместе'), everyDay: 'Ни одного пропуска', streak: (count) => `Самая длинная серия: ${days(count)}` },
  hours: { unit: ':00', caption: '— ваш самый занятый час', night: (percent) => `${percent}% запросов — с полуночи до 6 утра`, quiet: 'Ночью почти тишина' },
  lead: { caption: (count) => plural(count, 'смена лидера', 'смены лидера', 'смен лидера'), line: (model, percent) => `Лидер года — ${model}, ${percent}%` },
  models: { caption: (count) => plural(count, 'модель', 'модели', 'моделей'), newest: (model) => `Одна линия — одна модель. Новейшая — ${model}`, line: 'Одна линия — одна модель' },
  tools: { caption: (tool) => `запросов пришло из ${tool}`, since: (date) => `данные с ${date}` },
  reading: { caption: 'чтение : запись', line: (count) => `${count} токенов на каждый ответ`, read: 'прочитано', written: 'написано' },
  cache: { caption: 'ввода взято из кэша', line: (parts) => `1 часть новая, ${parts} — уже знакомые`, saved: (amount) => `экономия около ${amount}` },
  cost: { line: 'Оценка по ценам API', topMonth: (value, amount) => `максимум — ${value}, ${amount}`, unpriced: (count) => `без цены: ${requests(count)}`, other: 'Другие' },
  quota: { caption: (count) => `${plural(count, 'раз', 'раза', 'раз')} лимит выпит до дна`, pearl: 'Одна жемчужина — один раз', fastest: (count) => `Рекорд: 5-часовой лимит за ${minutes(count)}` },
  parallel: { caption: (count) => `${plural(count, 'запрос', 'запроса', 'запросов')} одновременно`, since: (since, at) => `С ${since}, пик — ${at}` },
  wait: { minutes: 'м', seconds: 'с', minutesOnly: 'мин', caption: 'длился самый долгий ответ', line: (date, model) => `${date}, ${model}`, wrote: (count) => `${count} токенов`, since: (date) => `С ${date}` },
  session: { caption: (count) => `${plural(count, 'запрос', 'запроса', 'запросов')} в одной сессии`, line: (count) => `${days(count)}, каждый слой — один день` },
  rings: { title: (year) => `Кольца ${year}`, line: 'Одно кольцо — один день, цвет — модель' },
  title: { yours: (year) => `Ваш титул ${year}`, also: 'Вы также получили', collected: (total, count) => `Получено титулов: ${count} из ${total}` },
  summary: {
    poster: (year) => `Итоги ${year}`, days, requests,
    active: (count) => plural(count, 'активный день', 'активных дня', 'активных дней'), streak: (count) => plural(count, 'день подряд', 'дня подряд', 'дней подряд'), hour: (hour) => `${hour}:00`, busiest: 'час пик', lead: 'модель года', cost: 'оценка стоимости', cache: 'из кэша', tool: (name) => `из ${name}`, quota: (count) => `${plural(count, 'раз', 'раза', 'раз')} до дна`,
  },
};
