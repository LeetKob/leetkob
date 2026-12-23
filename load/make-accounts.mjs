// Writes data/load-accounts.json: the 80 load-test students (and optionally the marking accounts),
// enrolled in CLASS_ID, for `npm run accounts -- data/load-accounts.json` on the server.
//   CLASS_ID=1 STUDENT_PASSWORD=… node load/make-accounts.mjs > data/load-accounts.json
const classId = Number(process.env.CLASS_ID || 1);
const password = process.env.STUDENT_PASSWORD;
if (!password || password.length < 8) {
  console.error('set STUDENT_PASSWORD (at least 8 characters)');
  process.exit(2);
}
const prefix = process.env.STUDENT_PREFIX || 'loadstudent';
const users = Array.from({ length: Number(process.env.STUDENTS || 80) }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    username: `${prefix}${n}`,
    name: `Load Student ${n}`,
    role: 'student',
    password,
    classes: [classId],
  };
});
// No "classes" entry: the class already exists, and listing it would rename it.
console.log(JSON.stringify({ classes: [], users }, null, 2));
