// End-to-end check of all three roles and the exam lifecycle against a RUNNING server with demo seed data.
// Usage: npm run test:e2e   (BASE=http://localhost:4000 by default). Creates test records, so use a development database.
const assert = require('node:assert');
const BASE = (process.env.BASE || 'http://localhost:4000') + '/api';
const stamp = Date.now();

async function call(method, path, token, body, expected = [200, 201]) {
  const form = body instanceof FormData;
  const res = await fetch(BASE + path, { method, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && !form && { 'content-type': 'application/json' }) },
    body: form ? body : body && JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  assert.ok([].concat(expected).includes(res.status), `${method} ${path} -> ${res.status} ${type.includes('json') ? JSON.stringify(data) : ''}`);
  return data;
}
const step = name => console.log('  ok -', name);
const login = async (who, pw) => (await call('POST', '/auth/login', null, { email: `${who}@prepnepal.test`, password: pw })).token;

(async () => {
  const admin = await login('admin', 'Admin@12345');
  const catalog = await call('GET', '/catalog');
  const category = catalog.categories.find(c => c.name === 'CMAT Preparation');
  const subject = catalog.subjects.find(s => s.category === category._id && s.name === 'Verbal Ability');
  const other = catalog.subjects.find(s => s.category === category._id && s.name === 'Logical Reasoning');
  step('admin login and catalogue');

  const email = `teacher${stamp}@example.com`;
  await call('POST', '/admin/users', admin, { name: 'E2E Teacher', email, role: 'teacher', password: 'Teacher@12345', categories: [category._id], subjects: [subject._id] });
  const teacher = (await call('POST', '/auth/login', null, { email, password: 'Teacher@12345' })).token;
  await call('GET', '/admin/users', teacher, undefined, 403);
  step('admin creates teacher; teacher blocked from admin API');

  const question = (n, extra = {}) => ({ title: `E2E ${stamp} question ${n}`, subject: subject._id, type: 'mcq', difficulty: 'easy', marks: 1, negativeMarks: 0.25,
    options: ['A', 'B', 'C', 'D'].map(key => ({ key, text: `Option ${key} ${n}` })), correct: ['A'], explanation: 'A is right', submit: true, ...extra });
  await call('POST', '/questions', teacher, question(0, { subject: other._id }), 403);
  const ids = [];
  for (let n = 1; n <= 5; n++) ids.push((await call('POST', '/questions', teacher, question(n)))._id);
  await call('POST', '/questions', teacher, question(1), 409);
  await call('POST', `/questions/${ids[0]}/review`, teacher, { status: 'approved' }, 403);
  for (const id of ids) await call('POST', `/questions/${id}/review`, admin, { status: 'approved' });
  step('teacher submits, duplicates and unassigned subject refused, admin approves');

  const csv = `title,category,subject,type,optionA,optionB,optionC,optionD,correct,difficulty,marks\nE2E ${stamp} imported,CMAT Preparation,Verbal Ability,mcq,a,b,c,d,B,medium,1\n`;
  const upload = new FormData(); upload.append('file', new Blob([csv]), 'q.csv');
  assert.equal((await call('POST', '/questions/import', teacher, upload)).imported, 1);
  assert.ok((await call('GET', '/questions/export?format=xlsx', teacher)).length > 1000);
  const note = new FormData(); note.append('title', `E2E notes ${stamp}`); note.append('subject', subject._id); note.append('file', new Blob(['hello']), 'n.txt');
  const material = await call('POST', '/materials', teacher, note);
  step('bulk import, export and material upload');

  const exam = await call('POST', '/exams', teacher, { title: `E2E mock ${stamp}`, category: category._id, mode: 'mock', kind: 'subject', questions: ids, distribution: [],
    durationMin: 10, passPercentage: 40, negativeEnabled: true, adaptive: false, instantFeedback: false, shuffle: true, allowResume: true, maxAttempts: 1, enabled: true });

  const reg = await call('POST', '/auth/register', null, { name: 'E2E Student', email: `student${stamp}@example.com`, phone: '9800000000', password: 'Student@12345', categories: [category._id], subjects: [] });
  const student = reg.token;
  await call('GET', '/questions', student, undefined, 403);
  await call('GET', `/materials/${material._id}/file`, student);
  const attempt = await call('POST', '/attempts', student, { exam: exam._id });
  assert.equal(attempt.items.length, 5);
  assert.ok(!JSON.stringify(attempt).includes('"correct"') && !JSON.stringify(attempt).includes('A is right'), 'answers leaked');
  step('student registers and starts exam without seeing answers');

  // 3 right, 1 wrong, 1 blank => 3 - 0.25
  for (let i = 0; i < 4; i++) await call('PATCH', `/attempts/${attempt._id}/answer`, student, { index: i, response: [i < 3 ? 'A' : 'B'], seconds: 5 });
  await call('POST', `/attempts/${attempt._id}/check`, student, { index: 0, response: ['A'] }, 403);
  const resumed = await call('POST', '/attempts', student, { exam: exam._id });
  assert.equal(resumed._id, attempt._id); assert.deepEqual(resumed.items[0].response, ['A']);
  await call('POST', `/attempts/${attempt._id}/submit`, student);
  await call('PATCH', `/attempts/${attempt._id}/answer`, student, { index: 4, response: ['A'] }, 409);
  const result = await call('GET', `/attempts/${attempt._id}`, student);
  assert.deepEqual([result.result.obtainedMarks, result.result.correct, result.result.incorrect, result.result.unattempted, result.result.percentage], [2.75, 3, 1, 1, 55]);
  assert.equal(result.items[0].explanation, 'A is right');
  await call('POST', '/attempts', student, { exam: exam._id }, 409);
  step('autosave, resume, submit, server grading, no edits or retakes afterwards');

  const me = await call('GET', '/insights/me', student);
  assert.equal(me.tests, 1);
  assert.ok((await call('GET', '/insights/leaderboard?period=daily', student)).some(r => r.self));
  assert.ok((await call('GET', '/insights/notifications', student)).items.some(n => n.type === 'result'));
  assert.equal((await call('GET', `/exams/${exam._id}/results`, teacher)).attempts.length, 1);
  assert.ok((await call('GET', '/insights/dashboard', teacher)).stats.attempts >= 1);
  assert.ok((await call('GET', '/insights/dashboard', admin)).stats.students >= 1);
  assert.ok((await call('GET', '/insights/reports/students?format=pdf', admin)).subarray(0, 4).toString() === '%PDF');
  assert.ok((await call('GET', '/insights/reports/teachers?format=xlsx', admin)).length > 1000);
  step('analytics, leaderboard, notifications, dashboards and reports');

  const practice = (await call('GET', '/exams', student)).find(e => e.title === 'Quantitative Ability: Adaptive Practice');
  const run = await call('POST', '/attempts', student, { exam: practice._id });
  assert.ok(run.items.every(q => q.difficulty === 'easy' || run.items.length > 5), 'new student starts on easy questions');
  const feedback = await call('POST', `/attempts/${run._id}/check`, student, { index: 0, response: [run.items[0].options[0].key] });
  assert.ok(feedback.correct.length);
  await call('POST', `/attempts/${run._id}/submit`, student);
  step('adaptive practice with instant feedback');

  console.log('All end-to-end checks passed');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
