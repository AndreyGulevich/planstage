import {service} from '../../examples/qualification/registry-service.mjs'
const [module,file,scenario]=process.argv.slice(2)
const run=await service(await import(module),file,scenario)
process.on('message',async({id,auth,request,revoked,disconnect})=>{
  process.send({id,response:await run(auth,request,revoked,disconnect)})
})
