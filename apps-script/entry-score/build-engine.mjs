// scripts/engine/ca_core.mjs (매일 분석 엔진)를 Apps Script에서 쓸 수 있게 Engine.gs 로 감싼다.
// 계산식은 한 글자도 고치지 않고, 맨 끝 export 줄만 빼고 CA_ENGINE 이라는 이름 안에 넣는다.
// 엔진을 고친 뒤에는 저장소 루트에서 다시 실행: node apps-script/entry-score/build-engine.mjs
// 시험(test/run-test.mjs)이 Engine.gs 가 이 결과와 같은지 확인한다.
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../..');
const SRC = path.join(ROOT, 'scripts', 'engine', 'ca_core.mjs');

export function buildEngine() {
  const src = fs.readFileSync(SRC, 'utf8');
  const body = src.replace(/^export \{[^}]*\};?\s*$/m, '');
  if (body === src) throw new Error('ca_core.mjs 의 export 줄을 찾지 못했어요.');
  return [
    '// 자동 생성 파일: 직접 고치지 마세요.',
    '// 원본: scripts/engine/ca_core.mjs (매일 분석 엔진). 다시 만들기: node apps-script/entry-score/build-engine.mjs',
    '// 저장소에 매일 분석이 없는 종목도 아침 분석과 같은 규칙으로 확정선·근거 점수를 계산하려고 넣었다.',
    'var CA_ENGINE = (function () {',
    body.trimEnd(),
    'return { analyze: analyze, fmtFn: fmtFn };',
    '})();',
    '',
  ].join('\n');
}

if (process.argv[1] === import.meta.filename) {
  fs.writeFileSync(path.join(HERE, 'Engine.gs'), buildEngine());
  console.log('Engine.gs 를 만들었어요.');
}
