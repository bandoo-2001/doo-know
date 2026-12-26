import dayjs from 'dayjs';
import chinese from 'dayjs/locale/zh-cn';
import picker from 'ant-design-vue/es/date-picker/locale/zh_CN';

// Ant uses Day.js to lay out the cells as well as render weekday and month names.
// Register local variants without changing the locale of other workspace views.
const locales = Array.from({ length: 7 }, (_, weekStart) => {
  const name = 'zh-todoo-' + weekStart;
  dayjs.locale({ ...chinese, name, weekStart }, undefined, true);
  return { ...picker, lang: { ...picker.lang, locale: name } };
});

export function toDooPickerLocale(weekStart: number) {
  return locales[weekStart] ?? locales[1];
}
