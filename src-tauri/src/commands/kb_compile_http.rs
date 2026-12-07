//! Bounded HTTP transport for an already-resolved, authorized provider route.
//! Route resolution/credential lookup stays with the host's existing provider service.
use super::{Completion, Model, stopped, MAX_TEXT};
use serde_json::{json,Value};
use std::{io::Read, sync::atomic::AtomicBool, time::Duration};
#[derive(Clone,Copy)] pub enum Protocol { Chat, Responses, Anthropic }
/// Deliberately no Debug/Serialize: endpoint credentials must not enter logs or DB.
pub struct HttpModel { endpoint:String, model:String, secret:String, protocol:Protocol, headers:Vec<(String,String)> }
impl HttpModel {
 pub fn new(endpoint:String,model:String,secret:String,protocol:Protocol,headers:Vec<(String,String)>)->Result<Self,String>{
  if !(endpoint.starts_with("https://")||endpoint.starts_with("http://"))||endpoint.contains(['\r','\n'])||model.trim().is_empty()||secret.trim().is_empty(){return Err("COMPILE_ROUTE".into());}
  for(k,v)in &headers{if k.is_empty()||k.contains(['\r','\n'])||v.contains(['\r','\n'])||["authorization","x-api-key","host","cookie","proxy-authorization","content-length","content-type","connection"].contains(&k.to_ascii_lowercase().as_str()){return Err("COMPILE_HEADER".into());}}
  Ok(Self{endpoint,model,secret,protocol,headers})
 }
 fn payload(&self,instruction:&str,data:&str,tokens:usize)->Value{match self.protocol{
  Protocol::Anthropic=>json!({"model":self.model,"max_tokens":tokens,"system":instruction,"messages":[{"role":"user","content":data}]}),
  Protocol::Responses=>json!({"model":self.model,"max_output_tokens":tokens,"instructions":instruction,"input":data,"store":false}),
  Protocol::Chat=>json!({"model":self.model,"max_tokens":tokens,"messages":[{"role":"system","content":instruction},{"role":"user","content":data}],"stream":false}),
 }}
}
impl Model for HttpModel {
 fn complete(&mut self,_stage:&str,instruction:&str,data:&str,max_output_tokens:usize,cancel:&AtomicBool)->Result<Completion,String>{
  stopped(cancel)?;
  let agent=ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(90)).build();
  let mut req=agent.post(&self.endpoint).set("Content-Type","application/json");
  req=match self.protocol{Protocol::Anthropic=>req.set("x-api-key",&self.secret).set("anthropic-version","2023-06-01"),_=>req.set("Authorization",&format!("Bearer {}",self.secret))};
  for(k,v)in &self.headers{req=req.set(k,v);}
  let response=req.send_json(self.payload(instruction,data,max_output_tokens)).map_err(|e|match e{ureq::Error::Status(code,_)=>format!("COMPILE_HTTP_STATUS_{code}"),_=>"COMPILE_HTTP_FAILED".into()})?;
  let mut bytes=vec![];response.into_reader().take((MAX_TEXT*2+1)as u64).read_to_end(&mut bytes).map_err(|_|"COMPILE_HTTP_READ")?;
  stopped(cancel)?;if bytes.len()>MAX_TEXT*2{return Err("COMPILE_HTTP_BUDGET".into());}
  let value:Value=serde_json::from_slice(&bytes).map_err(|_|"COMPILE_HTTP_JSON")?;
  parse_response(self.protocol,&value,max_output_tokens)
 }
}
pub fn parse_response(protocol:Protocol,value:&Value,max_tokens:usize)->Result<Completion,String>{
 let (text,used)=match protocol{
  Protocol::Chat=>{if value["choices"][0]["finish_reason"]!="stop"{return Err("COMPILE_HTTP_INCOMPLETE".into());}(value["choices"][0]["message"]["content"].as_str().unwrap_or("").to_string(),value["usage"]["completion_tokens"].as_u64())},
  Protocol::Responses=>{if value["status"]!="completed"{return Err("COMPILE_HTTP_INCOMPLETE".into());}(value["output"].as_array().map(|a|a.iter().flat_map(|v|v["content"].as_array().into_iter().flatten()).filter_map(|v|if v["type"]=="output_text"{v["text"].as_str()}else{None}).collect::<Vec<_>>().join("")).unwrap_or_default(),value["usage"]["output_tokens"].as_u64())},
  Protocol::Anthropic=>{if value["stop_reason"]!="end_turn"{return Err("COMPILE_HTTP_INCOMPLETE".into());}(value["content"].as_array().map(|a|a.iter().filter_map(|v|if v["type"]=="text"{v["text"].as_str()}else{None}).collect::<Vec<_>>().join("")).unwrap_or_default(),value["usage"]["output_tokens"].as_u64())},
 };
 if text.trim().is_empty()||text.len()>MAX_TEXT{return Err("COMPILE_HTTP_OUTPUT".into());}
 // Missing usage reserves the whole requested allowance; never pretend zero tokens.
 let used=used.map(|v|v as usize).unwrap_or(max_tokens);
 if used>max_tokens{return Err("COMPILE_OUTPUT_BUDGET".into());}
 Ok(Completion{text,output_tokens:used})
}
