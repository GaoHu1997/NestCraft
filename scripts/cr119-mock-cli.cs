// 只用于独立验证：模拟CLI，实际启动应用的MCP子进程并调用浏览器工具。
using System;using System.IO;using System.Text;using System.Diagnostics;using System.Collections;using System.Collections.Generic;using System.Web.Script.Serialization;
class BrowserCliFixture{
 static JavaScriptSerializer json=new JavaScriptSerializer(){MaxJsonLength=16000000};
 static Dictionary<string,object> Obj(object x){return (Dictionary<string,object>)x;}
 static object Request(Process p,int id,string method,object args){p.StandardInput.WriteLine(json.Serialize(new {jsonrpc="2.0",id=id,method=method,@params=args}));p.StandardInput.Flush();string line=p.StandardOutput.ReadLine();if(line==null)throw new Exception("MCP退出");return Obj(json.DeserializeObject(line))["result"];}
 static object Call(Process p,int id,string name,object args){return Request(p,id,"tools/call",new {name=name,arguments=args});}
 static int Main(string[] args){Console.OutputEncoding=new UTF8Encoding(false);foreach(string a in args)if(a=="--version"){Console.WriteLine("9.9.9-browser-fixture");return 0;}
  try{Console.In.ReadToEnd();string path=null;for(int i=0;i<args.Length-1;i++)if(args[i]=="--mcp-config")path=args[i+1];if(path==null)throw new Exception("缺MCP配置");
   var config=Obj(json.DeserializeObject(File.ReadAllText(path)));var row=Obj(Obj(config["mcpServers"])["workbench"]);var start=new ProcessStartInfo((string)row["command"]){UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,CreateNoWindow=true,StandardOutputEncoding=Encoding.UTF8};
   var argv=(object[])row["args"];foreach(object arg in argv)start.Arguments+="\""+((string)arg).Replace("\"","\\\"")+"\" ";
   if(row.ContainsKey("env"))foreach(var e in Obj(row["env"]))start.EnvironmentVariables[e.Key]=(string)e.Value;
   var p=Process.Start(start);Request(p,1,"initialize",new {protocolVersion="2024-11-05"});var catalog=Obj(Request(p,2,"tools/list",new {}));
   var listed=Obj(Call(p,3,"browser_tabs",new {action="list"}));var content=(object[])listed["content"];var value=Obj(json.DeserializeObject((string)Obj(content[0])["text"]));var tabs=(object[])value["tabs"];if(tabs.Length==0)throw new Exception("没有当前会话标签页");string tab=(string)Obj(tabs[0])["id"];
   var image=Obj(Call(p,4,"browser_screenshot",new {tabId=tab}));var blocks=(object[])image["content"];bool hasImage=false;foreach(object b in blocks)if((string)Obj(b)["type"]=="image")hasImage=true;
   var forbidden=Obj(Call(p,5,"browser_tabs",new {action="takeover",tabId=tab}));
   string output=Environment.GetEnvironmentVariable("CR119_MOCK_RESULT");File.WriteAllText(output+".ready","ready");
   var until=DateTime.UtcNow.AddSeconds(15);while(!File.Exists(output+".go")&&DateTime.UtcNow<until)System.Threading.Thread.Sleep(30);
   if(!File.Exists(output+".go"))throw new Exception("接管验证未释放");
   var paused=Obj(Call(p,6,"browser_snapshot",new {tabId=tab}));
   var background=Obj(Call(p,7,"browser_tabs",new {action="new"}));var backgroundValue=Obj(json.DeserializeObject((string)Obj(((object[])background["content"])[0])["text"]));
   var result=new {catalogCount=((object[])catalog["tools"]).Length,tabId=tab,imageBlock=hasImage,imageReply=hasImage?null:image,forbiddenRejected=forbidden.ContainsKey("isError")&&(bool)forbidden["isError"],takeoverRejected=paused.ContainsKey("isError")&&(bool)paused["isError"]&&json.Serialize(paused).Contains("user_takeover"),backgroundTab=backgroundValue["tabId"]};
   File.WriteAllText(Environment.GetEnvironmentVariable("CR119_MOCK_RESULT"),json.Serialize(result),new UTF8Encoding(false));p.StandardInput.Close();p.WaitForExit(3000);if(!p.HasExited)p.Kill();
   Console.WriteLine(json.Serialize(new {type="system",subtype="init",session_id="cr119-fixture-thread"}));Console.WriteLine(json.Serialize(new {type="assistant",message=new {content=new[]{new {type="text",text="MCP浏览器验证完成"}}}}));Console.WriteLine(json.Serialize(new {type="result",subtype="success",is_error=false,result="MCP浏览器验证完成",session_id="cr119-fixture-thread",usage=new {input_tokens=5,output_tokens=4}}));return 0;
  }catch(Exception e){var target=Environment.GetEnvironmentVariable("CR119_MOCK_RESULT");if(target!=null)File.WriteAllText(target,json.Serialize(new {error=e.ToString()}));Console.Error.WriteLine(e.ToString());return 1;}
 }
}
