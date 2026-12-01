import { unzipSync } from 'fflate';
import { createEditorSource } from '../editor/document';

const MAX_TEXT = 160 * 1024;
const MAX_DOCX = 5 * 1024 * 1024;

export async function importDocument(file: File): Promise<string> {
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension === 'md' || extension === 'markdown' || extension === 'txt') {
    if (file.size > MAX_TEXT) throw new Error('文档过大');
    const text = await file.text();
    return extension !== 'txt' && /^---\r?\n/.test(text) ? text : createEditorSource(text);
  }
  if (extension !== 'docx') throw new Error('请选择 Markdown、TXT 或 DOCX');
  if (file.size > MAX_DOCX) throw new Error('Word 文件过大');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let document: Uint8Array;
  let hasAttachments = false;
  try {
    document = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (/^word\/(?:media|embeddings|charts)\//.test(name)) hasAttachments = true;
        return name === 'word/document.xml' && originalSize <= 2 * 1024 * 1024;
      },
    })['word/document.xml'];
  } catch {
    throw new Error('无法读取 Word 文档');
  }
  if (hasAttachments) throw new Error('Word 文档含图片或嵌入对象，请先导出纯文字后导入');
  if (!document) throw new Error('Word 正文为空或超出容量');
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(document), 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('Word 正文格式无效');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const paragraphs = Array.from(xml.getElementsByTagNameNS(ns, 'p'), (paragraph) => {
    const get = (node: Element, name: string) => node.getElementsByTagNameNS(ns, name)[0];
    const style = get(paragraph, 'pStyle')?.getAttributeNS(ns, 'val') ?? '';
    const heading = /^(?:Heading|标题)([1-6])$/i.exec(style);
    const runs = Array.from(paragraph.getElementsByTagNameNS(ns, 'r'), (run) => {
      const text = Array.from(run.getElementsByTagNameNS(ns, 't'), (item) => item.textContent ?? '').join('');
      if (!text.trim()) return text;
      const strong = get(run, 'b') && get(run, 'b').getAttributeNS(ns, 'val') !== '0';
      const italic = get(run, 'i') && get(run, 'i').getAttributeNS(ns, 'val') !== '0';
      const marks = strong && italic ? '***' : strong ? '**' : italic ? '*' : '';
      return marks + text + marks;
    }).join('');
    return heading ? '#'.repeat(Number(heading[1])) + ' ' + runs : get(paragraph, 'numPr') ? '- ' + runs : runs;
  });
  const result = paragraphs.join('\n\n').trim();
  if (!result || new TextEncoder().encode(result).length > MAX_TEXT) throw new Error('无法提取正文，或正文过长');
  return createEditorSource(result);
}
