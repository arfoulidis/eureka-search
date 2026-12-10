import re
src = open('ref/GreekStemmer.java', encoding='utf-8').read().split('\n')
body = '\n'.join(src[74:891])  # rule0 .. rule22 (lines 75-891)
helpers_start = next(i for i,l in enumerate(src) if 'private boolean endsWithVowel(' in l)
# rules
body = re.sub(r'private static final CharArraySet (\w+) =\s*new CharArraySet\(\s*Arrays\.asList\((.*?)\),\s*false\);',
              lambda m: 'const %s = new Set<string>([%s]);' % (m.group(1), m.group(2)), body, flags=re.S)
body = re.sub(r'private int (rule\d+)\(char\[\] s, int len\) \{', r'function \1(s: string[], len: number): number {', body)
body = re.sub(r'(\w+)\.contains\(s, 0, len\)', r'inSet(\1, s, len)', body)
body = body.replace('final boolean ', 'const ').replace('boolean removed = false;', 'let removed = false;')
body = re.sub(r'\bfinal int origLen', 'const origLen', body)
# strip javadoc leftover
out = '''// Port of Apache Lucene GreekStemmer (Apache-2.0), itself an implementation of
// Georgios Ntais, "Development of a Stemmer for the Greek Language".
// Input MUST be lowercased, tonos-stripped, final sigma folded to sigma.
// Generated mechanically by ref/port.py from ref/GreekStemmer.java; do not hand-edit rules.

function endsWith(s: string[], len: number, suffix: string): boolean {
  const n = suffix.length;
  if (n > len) return false;
  for (let i = n - 1; i >= 0; i--) if (s[len - (n - i)] !== suffix[i]) return false;
  return true;
}

function endsWithVowel(s: string[], len: number): boolean {
  return len !== 0 && 'αεηιουω'.includes(s[len - 1]!);
}

function endsWithVowelNoY(s: string[], len: number): boolean {
  return len !== 0 && 'αεηιοω'.includes(s[len - 1]!);
}

function inSet(set: Set<string>, s: string[], len: number): boolean {
  return set.has(s.slice(0, len).join(''));
}

'''
out += body.replace('\n  ', '\n') + '\n'
# the rule bodies are all one-level indented in java; unindent roughly done above
out += '''
export function stemGreek(word: string): string {
  const s = [...word];
  let len = s.length;
  if (len < 4) return word;
  const origLen = len;
  const rules = [rule0, rule1, rule2, rule3, rule4, rule5, rule6, rule7, rule8, rule9, rule10,
    rule11, rule12, rule13, rule14, rule15, rule16, rule17, rule18, rule19, rule20];
  for (const r of rules) len = r(s, len);
  if (len === origLen) len = rule21(s, len);
  return s.slice(0, rule22(s, len)).join('');
}
'''
open('src/text/stemmer.ts','w',encoding='utf-8').write(out)
