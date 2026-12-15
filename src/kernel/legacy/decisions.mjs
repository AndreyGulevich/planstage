export const ready = data => ({version:1,...data,status:"READY",reasons:[]});
export const reason = (code,message=code) => ({code,message});
export const refused = (code,status="BLOCKED",message) => ({version:1,status,reasons:[reason(code,message)]});

export class Refusal extends Error {
  constructor(code,status="BLOCKED") { super(code); this.status=status; }
}
export function requireThat(condition,code,status) {
  if (!condition) throw new Refusal(code,status);
}
export async function attempt(work) {
  try { return await work(); }
  catch (error) {
    return error instanceof Refusal ? refused(error.message,error.status) :
      refused("MIGRATION_UNCERTAIN","UNKNOWN","Проверьте доступность и целостность данных, повторите с тем же ID.");
  }
}
export async function isolate(exclusive,request) {
  requireThat(exclusive===true || typeof exclusive==="function" && await exclusive(request)===true,
    "EXCLUSIVE_ACCESS_REQUIRED");
}
