const no = () => { throw new Error('fs unavailable'); };
export function existsSync() { return false; }
export const readFileSync = no, writeFileSync = no, renameSync = no;
export function readdirSync() { return []; }
export function mkdirSync() {}
export default { existsSync, readFileSync, writeFileSync, renameSync, readdirSync, mkdirSync };
