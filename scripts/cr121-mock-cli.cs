// CR-121隔离集成夹具：仅合成输出，不访问任何供应商或用户文件。
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Threading;
class OrchestrationFixture {
  static JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=4000000 };
  static void Emit(object value) { Console.WriteLine(json.Serialize(value)); Console.Out.Flush(); }
  static string Arg(string[] args,string key) { for(int i=0;i<args.Length-1;i++) if(args[i]==key)return args[i+1]; return ""; }
  static int Main(string[] args) {
    Console.InputEncoding=new UTF8Encoding(false);
    Console.OutputEncoding=new UTF8Encoding(false);
    foreach(string arg in args) { if(arg=="--version"){Console.WriteLine("0.172.0-cr121-fixture");return 0;} if(arg=="--child-sleep"){Thread.Sleep(60000);return 0;} }
    string cli=Path.GetFileNameWithoutExtension(Process.GetCurrentProcess().MainModule.FileName).ToLowerInvariant();
    string prompt=Console.In.ReadToEnd(), log=Environment.GetEnvironmentVariable("CR121_MOCK_LOG");
    bool review=prompt.Contains("你是独立评审成员"), unknown=prompt.Contains("[UNKNOWN_USAGE]"), fail=prompt.Contains("[EXEC_FAIL]"), slow=prompt.TrimStart().StartsWith("[SLOW]");
    int pid=Process.GetCurrentProcess().Id;string file=Path.Combine(log,pid+"-"+Guid.NewGuid().ToString("N")+".json");
    int childPid=0;
    if(prompt.Contains("[CHILD_SLEEP]")) {var p=Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName,"--child-sleep") {UseShellExecute=false,CreateNoWindow=true});childPid=p.Id;slow=true;}
    File.WriteAllText(file,json.Serialize(new {cli=cli,pid=pid,childPid=childPid,args=args,prompt=prompt,cwd=Environment.CurrentDirectory,startedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),review=review}),new UTF8Encoding(false));
    if(slow)Thread.Sleep(10000);else Thread.Sleep(review?180:120);
    if(prompt.Contains("[FAIL_ONCE]")) {try{using(var s=new FileStream(Path.Combine(log,"once-"+Math.Abs(prompt.GetHashCode())+".flag"),FileMode.CreateNew)){}fail=true;}catch(IOException){fail=false;}}
    if(prompt.Contains("[QUOTA]")){Emit(new {type="error",error=new {code="rate_limit_exceeded",message="429 quota exceeded synthetic"}});return 1;}
    string verdict=prompt.Contains("[REVIEW_FAIL]")?"fail":"pass";
    string text=review?json.Serialize(new {verdict=verdict,reasons=new[]{"已审查同一冻结输入并回应上一轮意见（隔离夹具）"},issues=verdict=="fail"?new[]{"合成问题待修正"}:new string[0],stance="agree"}):"# 合成节点产物\n"+prompt;
    object usage=unknown?null:(object)new {input_tokens=20,output_tokens=10,cache_read_input_tokens=0};
    if(cli=="codex") {if(fail){Emit(new {type="turn.failed",error=new {message="exec_failed synthetic"},usage=usage});return 1;}Emit(new {type="thread.started",thread_id="fixture-thread"});Emit(new {type="item.completed",item=new {id="item",type="agent_message",text=text}});Emit(new {type="turn.completed",usage=usage});}
    else if(cli=="grok") {Emit(new {type="text",data=text});Emit(new {type="usage",usage=usage});Emit(new {type="end"});}
    else {Emit(new {type="result",subtype=fail?"error_during_execution":"success",is_error=fail,result=text,usage=usage,total_cost_usd=unknown?(double?)null:0.01});if(fail)return 1;}
    return 0;
  }
}
