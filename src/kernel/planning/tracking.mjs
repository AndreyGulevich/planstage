import {matchesGlob} from "node:path";

const blocked=(code,message)=>({status:"BLOCKED",reasons:[{code,message}]});

export function trackingArtifact(binding) {
  const pattern=binding.apply?.tracks;
  const found=binding.artifacts.filter(a=>a.generates===pattern);
  if(typeof pattern!=="string" || !pattern || found.length!==1 ||
      pattern.split("/").some(part=>!part || part==="." || part==="..") || /[\\:\0]/.test(pattern))
    return blocked("TASK_PATTERN","Нужен один материал с маской apply.tracks "+(pattern??"(нет)")+
      ". Объявлены generates "+binding.artifacts.map(a=>a.generates).join(", "));
  if(matchesGlob("stages.yaml",pattern))
    return blocked("TASK_GRAPH","Маска задач "+pattern+" захватывает путь графа stages.yaml.");
  return {status:"READY",value:found[0]};
}

export function validNumber(task,numbers) {
  const number=/^(\d+)\.(\d+)\s+\S/.exec(task.description);
  const normalize=s=>s.replace(/^0+(?=\d)/,"");
  if(!number || !task.group || normalize(number[1])!==normalize(task.group)) return false;
  const id=normalize(number[1])+"."+normalize(number[2]);
  if(numbers.has(id)) return false;
  numbers.add(id);
  return true;
}

/**
 * Пути ответа и файлов приведены к каталогу изменения в проверенной копии.
 * @param {import("../types.js").Binding} binding
 * @param {Record<string,unknown>} reply
 * @param {import("../types.js").Entry[]} files
 * @returns {import("../types.js").CoreOperationResult<import("../types.js").TrackedTask[]>}
 */
export function track(binding,reply,files,{draft=false}={}) {
  const artifact=trackingArtifact(binding);
  if(artifact.status!=="READY") return artifact;
  if(reply.taskTrackingConfigured!==true) return blocked("TASK_TRACKING","Нет отслеживания задач.");
  if(reply.unavailableTrackingFiles!==undefined &&
    (!Array.isArray(reply.unavailableTrackingFiles) || reply.unavailableTrackingFiles.length))
    return {status:"UNKNOWN",reasons:[{code:"TASK_READ",message:"Не все файлы задач доступны."}]};
  const {tasks,progress}=reply;
  if(!Array.isArray(tasks)) return blocked("TASK_LIST","Нет списка задач.");
  const complete=tasks.filter(item=>item?.done===true).length;
  if(progress?.total!==tasks.length || progress.complete!==complete || progress.remaining!==tasks.length-complete)
    return blocked("TASK_PROGRESS","Счётчики OpenSpec расходятся со списком задач. Проверьте пустые пункты.");
  const paths=new Map();
  for(const file of files) {
    if(typeof file.path!=="string" || file.path.split("/").some(p=>!p || p===".." || p===".") ||
      /[\\:\0]/.test(file.path) || !matchesGlob(file.path,artifact.value.generates) ||
      paths.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256))
      return blocked("TASK_FILE","Неверный путь или SHA-256 файла задач "+file.path);
    paths.set(file.path,file.sha256);
  }
  const lines=new Map(),numbers=new Set(),value=[];
  for(const item of tasks) {
    const {sourcePath,line,description,done,group}=item??{};
    if(!paths.has(sourcePath) || !Number.isSafeInteger(line) || line<=(lines.get(sourcePath)??0) ||
       typeof description!=="string" || !description.trim() || typeof done!=="boolean")
      return blocked("TASK_LOCATION","Не удалось сопоставить пункт "+sourcePath+"#"+line);
    lines.set(sourcePath,line);
    const task={taskFormat:binding.taskFormat,sourcePath,line,description,done,sha256:paths.get(sourcePath),group};
    if(binding.taskFormat==="spec-driven" && !validNumber(task,numbers))
      return blocked("TASK_NUMBER","Проверьте номер пункта и группу "+sourcePath+"#"+line);
    value.push(task);
  }
  if(lines.size!==paths.size || !value.length && !draft)
    return blocked("TASK_EMPTY","В каждом файле должен быть хотя бы один пункт.");
  return {status:"READY",value};
}
