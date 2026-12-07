// runs every test file in order; any failed assert stops with a stack trace
for (const f of ["./domain.test.ts", "./migration.test.ts", "./app.test.ts"]) {
  await import(f);
  console.log("ok", f);
}
export {};
