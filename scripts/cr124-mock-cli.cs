// CR-124 隔离原生IPC夹具：有输出及MCP后失败，resume在原线程成功。不执行外部工具。
using System;
using System.Text;
class Program {
 static int Main(string[] args) {
  Console.OutputEncoding=new UTF8Encoding(false);bool resume=false;string id="11111111-2222-4333-8444-555555555555";
  for(int i=0;i<args.Length;i++){if(args[i]=="--version"){Console.WriteLine("9.9.9-mock");return 0;}if(args[i]=="resume"&&i+1<args.Length){resume=true;id=args[i+1];}}
  Console.In.ReadToEnd();
  Console.WriteLine("{\"type\":\"thread.started\",\"thread_id\":\""+id+"\"}");
  if(resume){Console.WriteLine("{\"type\":\"item.completed\",\"item\":{\"id\":\"a2\",\"type\":\"agent_message\",\"text\":\"失败后原线程恢复成功\"}}");Console.WriteLine("{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":5,\"output_tokens\":4}}");return 0;}
  Console.WriteLine("{\"type\":\"item.completed\",\"item\":{\"id\":\"a1\",\"type\":\"agent_message\",\"text\":\"失败前已产生输出\"}}");
  Console.WriteLine("{\"type\":\"item.started\",\"item\":{\"id\":\"m1\",\"type\":\"mcp_tool_call\",\"server\":\"workbench\",\"tool\":\"read_skill\",\"arguments\":{}}}");
  Console.WriteLine("{\"type\":\"item.completed\",\"item\":{\"id\":\"m1\",\"type\":\"mcp_tool_call\",\"server\":\"workbench\",\"tool\":\"read_skill\",\"arguments\":{},\"status\":\"completed\",\"result\":{\"content\":[{\"type\":\"text\",\"text\":\"合成技能读取完成\"}]},\"error\":null}}");
  Console.WriteLine("{\"type\":\"turn.failed\",\"error\":{\"message\":\"invalid_request\"}}");Console.Out.Flush();return 1;
 }
}
