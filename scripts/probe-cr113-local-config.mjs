import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
// Narrow red-capable probe: compiles the production config validator verbatim,
// without provider/secret/database/runtime dependencies. Not an end-to-end claim.
const path='src-tauri/src/commands/kb_entities.rs',source=readFileSync(path,'utf8');
const start=source.indexOf('pub struct EntityConfig {'),end=source.lastIndexOf('#[derive',source.indexOf('pub struct SourceChunk'));
if(start<0||end<start)throw Error('Production config seam changed; update probe rather than pass without testing.');
const section=source.slice(start,end).replaceAll('\r\n','\n').replace(/^[\t ]*#\[serde\(default\)\]\n/gm,'');if(section.includes('#[serde'))throw Error('Unexpected derive in validator seam');
const temp=mkdtempSync(join(tmpdir(),'nestcraft-cr113-config-probe-')),rs=join(temp,'probe.rs'),exe=join(temp,'probe.exe');
writeFileSync(rs,section+'\nfn main(){let config=EntityConfig::default(); match config.validate(){Ok(())=>println!("LOCAL_DEFAULT_OK"),Err(error)=>{eprintln!("{error}");std::process::exit(10);}}}\n');
let run=spawnSync('rustc',[rs,'--edition','2021','-o',exe],{stdio:'inherit'});if(run.status!==0)process.exit(run.status??1);
run=spawnSync(exe,[],{stdio:'inherit'});
const result={time:new Date().toISOString(),probe:'production EntityConfig::default().validate() compiled verbatim',source:path,sourceSha256:createHash('sha256').update(source).digest('hex'),expected:'default local config passes without provider/model/consent',actualExit:run.status,ok:run.status===0,scope:'configuration gate only; no model, HTTP, DB, app, private data or source edits',generatedTemp:temp};
writeFileSync(resolve(result.ok?'docs/Test/cr113-config-probe-green.json':'docs/Test/cr113-config-probe.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result));process.exitCode=result.ok?0:1;
