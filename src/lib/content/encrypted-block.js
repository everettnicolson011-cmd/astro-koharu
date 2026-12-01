import remarkDirective from 'remark-directive';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

const parser = unified().use(remarkParse).use(remarkDirective);

export function hasEncryptedBlock(source) {
  if (!/:{3,}[ \t]*encrypted\b/.test(source)) return false;
  if (/^[ \t]*:{3,}[ \t]*encrypted\b/m.test(source)) return true;
  let encrypted = false;
  visit(parser.parse(source), 'containerDirective', ({ name }) => {
    if (name === 'encrypted') {
      encrypted = true;
      return 'exit';
    }
  });
  return encrypted;
}
