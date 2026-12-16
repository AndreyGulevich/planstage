// Отдельный процесс для каждой копии. Удостоверения и транспорт остаются
// в доверенном модуле родительского процесса.
import {once} from 'node:events';

const {coreDecision}=await import(process.argv[2]);
for(;;) {
  const [{method,input,scope}]=await once(process,'message');
  const client=coreDecision.createSharedRegistryClient({
    scope,address:'ipc',auth:input.actor,
    async transport({request,auth}) {
      process.send({request,auth});
      const [reply]=await once(process,'message');
      return reply;
    }
  });
  process.send({result:await client[method](input)});
}
