import {digest,sha256} from '../hash.mjs';
import {isDeepStrictEqual} from 'node:util';

export const filled = value => typeof value === 'string' && value.trim().length > 0;
export const own = (map, key) => map && Object.hasOwn(map,key) ? map[key] : undefined;
export const hash = value => typeof value === 'string' ? sha256(value) : digest(value);
export const same = isDeepStrictEqual;
export const reason = (code,message,detail={}) => ({code,message,...detail});
/**
 * @template {object} [T={}]
 * @param {Array<{code:string,message:string,unknown?:boolean}>} [reasons]
 * @param {T} [fields]
 * @returns {{version:1,status:'READY'|'BLOCKED'|'UNKNOWN',reasons:Array<{code:string,message:string,unknown?:boolean}>} & T}
 */
export const decision = (reasons=[],fields={}) => ({
  version:1, status: reasons.some(r=>!r.unknown) ? 'BLOCKED' : reasons.length ? 'UNKNOWN' : 'READY', reasons, ...fields
});
export const failure = (code,message,detail) => decision([reason(code,message,detail)]);

export function cycles(edges) {
  const active=new Set(),done=new Set(),path=[],found=[];
  function walk(id) {
    if(active.has(id)) { found.push([...path.slice(path.indexOf(id)),id]); return; }
    if(done.has(id)) return;
    active.add(id);
    path.push(id);
    for(const next of edges.get(id) ?? []) walk(next);
    path.pop();
    active.delete(id);
    done.add(id);
  }
  for(const id of edges.keys()) walk(id);
  return found;
}
