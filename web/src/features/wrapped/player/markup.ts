/** 已经是安全 HTML 的片段。 */
export class Markup {
  readonly text: string;
  constructor(text: string) { this.text = text; }
}

type Value = string | number | false | null | undefined | Markup | readonly Markup[];

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const render = (value: Value): string => {
  if (value === false || value === null || value === undefined) return '';
  if (value instanceof Markup) return value.text;
  if (typeof value === 'object') return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]);
};

/** 模板里的文字默认转义，模型名等来自请求的内容不会变成标签。 */
export const html = (parts: TemplateStringsArray, ...values: Value[]) => new Markup(parts.reduce((text, part, index) => text + render(values[index - 1]) + part));
