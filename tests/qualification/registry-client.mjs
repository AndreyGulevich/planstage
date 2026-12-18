// Транспорт и удостоверения остаются в родительском процессе.
import {once} from 'node:events'
for(;;) {
  const [{method,input,actor}]=await once(process,'message')
  process.send({request:{method,input},auth:actor})
  const [reply]=await once(process,'message')
  process.send({result:reply??{status:'UNKNOWN',reasons:[{code:'SERVICE_UNAVAILABLE'}]}})
}
