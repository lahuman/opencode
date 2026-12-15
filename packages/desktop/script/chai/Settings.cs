using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Threading.Tasks;

namespace Chai {
public class Catalog {
    public int schemaVersion = 1;
    public List<Provider> providers = new List<Provider>();
    public Selection @default;
    public bool browse;
}
public class Selection { public string providerID, modelID; }
public class Provider {
    public string id, displayName, baseURL, kind, secret;
    public bool enabled = true;
    public List<Model> models = new List<Model>();
    public override string ToString() { return id; }
}
public class Model {
    public string id, displayName, reasoning;
    public int? context, output;
    public bool? tools, vision;
    public double? temperature;
}
public class Credentials {
    public string apiKey = "";
    public Dictionary<string,string> headers = new Dictionary<string,string>();
}
public static class Store {
    public static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    public static readonly string FileName = Path.Combine(Root,"enterprise","providers.json");
    public static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    public static readonly Encoding Utf = new UTF8Encoding(false);
    public static Catalog Read() {
        var data = Json.Deserialize<Catalog>(File.ReadAllText(FileName));
        if (data.schemaVersion != 1) throw new InvalidDataException();
        foreach (var p in data.providers)
            if (p.kind == null) p.kind = p.id == "litellm" ? "LiteLLM" : "OpenAI";
        return data;
    }
    static byte[] Salt(Provider p) { return Utf.GetBytes("CHAI\n"+p.id+"\n"+p.baseURL); }
    public static Credentials Open(Provider p) {
        if (String.IsNullOrEmpty(p.secret)) return new Credentials();
        var bytes = ProtectedData.Unprotect(Convert.FromBase64String(p.secret), Salt(p), DataProtectionScope.CurrentUser);
        return Json.Deserialize<Credentials>(Utf.GetString(bytes));
    }
    public static string Seal(Provider p, Credentials c) {
        if (c.apiKey.Length == 0 && c.headers.Count == 0) return null;
        return Convert.ToBase64String(ProtectedData.Protect(Utf.GetBytes(Json.Serialize(c)), Salt(p), DataProtectionScope.CurrentUser));
    }
    public static void Save(Catalog data) {
        var temp = FileName+"."+Guid.NewGuid()+".tmp";
        try {
            File.WriteAllText(temp,Json.Serialize(data),Utf);
            File.Replace(temp,FileName,null);
        } finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    public static void Bootstrap() {
        if (!Console.IsOutputRedirected || !Console.IsInputRedirected || Console.ReadLine() != "CHAI-IPC") throw new InvalidOperationException();
        var data = Read();
        data.providers.RemoveAll(p => !p.enabled);
        var secrets = new Dictionary<string, Credentials>();
        foreach(var p in data.providers) {
            try { secrets.Add(p.id,Open(p)); }
            catch(CryptographicException) { p.enabled=false; }
        }
        data.providers.RemoveAll(p=>!p.enabled);
        if(data.@default!=null&&!data.providers.Any(p=>p.id==data.@default.providerID&&p.models.Any(m=>m.id==data.@default.modelID))) data.@default=null;
        foreach (var p in data.providers) p.secret=null;
        var text=Json.Serialize(new {catalog=data,providers=secrets,browse=data.browse});
        using (var stream = new StreamWriter(Console.OpenStandardOutput(),Utf)) stream.Write(text);
    }
    public static async Task<string> Request(Provider p, Credentials c, string route, object body) {
        // The portable .NET Framework compiler defaults to SSL 3.0 and TLS 1.0.
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        using (var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect=false, UseProxy=false })) {
            client.Timeout=TimeSpan.FromSeconds(25);
            client.MaxResponseContentBufferSize=4194304;
            if (c.apiKey.Length>0) client.DefaultRequestHeaders.Authorization=new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer",c.apiKey);
            foreach (var pair in c.headers) client.DefaultRequestHeaders.Add(pair.Key,pair.Value);
            string url=p.baseURL+"/"+route;
            using (var response=body==null ? await client.GetAsync(url) : await client.PostAsync(url,new StringContent(Json.Serialize(body),Utf,"application/json"))) {
                if (!response.IsSuccessStatusCode) throw new ApplicationException("HTTP "+(int)response.StatusCode+" · URL, 키, 모델 권한을 확인하세요.");
                return await response.Content.ReadAsStringAsync();
            }
        }
    }
    public class Edit {
        public Catalog catalog;
        public string action, apiKey, headers, model, original;
        public bool clear;
        public int index;
    }
    public class ModelList {public List<Model> data;}
    public class Completion { public List<Choice> choices; }
    public class Choice { public Message message; }
    public class Message { public string content; }
    static object Apply(Edit edit) {
        var data=edit.catalog;
        if (File.ReadAllText(FileName)!=edit.original)
            throw new ApplicationException("다른 창에서 설정을 변경했습니다. 새로고침 후 다시 시도하세요.");
        if(edit.index>=0) {
            var p=data.providers[edit.index];
            Uri url;
            if(!Uri.TryCreate(p.baseURL,UriKind.Absolute,out url)||!(url.Scheme=="http"||url.Scheme=="https")||
               url.UserInfo!=""||url.Query!=""||url.Fragment!="")
                throw new ApplicationException("기본 URL을 확인하세요. 예시 https://proxy.company.local/v1");
            if (url.AbsolutePath.EndsWith("/chat/completions") || url.AbsolutePath.EndsWith("/models"))
                throw new ApplicationException("기본 URL에서 /chat/completions 또는 /models를 빼고 입력하세요.");
            var credentials=edit.clear ? new Credentials() : Open(p);
            if(!String.IsNullOrEmpty(edit.apiKey)) credentials.apiKey=edit.apiKey;
            if(!String.IsNullOrWhiteSpace(edit.headers)) {
                try { credentials.headers=Json.Deserialize<Dictionary<string,string>>(edit.headers); }
                catch { throw new ApplicationException("추가 헤더는 JSON 객체로 입력하세요."); }
                if(credentials.headers==null||credentials.headers.Any(h=>!System.Text.RegularExpressions.Regex.IsMatch(h.Key,@"^[a-zA-Z0-9_-]+$")||
                    new[]{"authorization","host","content-length","connection","transfer-encoding","proxy-authorization"}.Contains(h.Key.ToLowerInvariant())||
                    h.Value==null||h.Value.Contains("\r")||h.Value.Contains("\n")))throw new ApplicationException("추가 헤더 이름과 값을 확인하세요.");
            }
            if(edit.action=="import"||edit.action=="list") {
                var text=Request(p,credentials,"models",null).GetAwaiter().GetResult();
                ModelList list;
                try { list=Json.Deserialize<ModelList>(text); }
                catch (ArgumentException) { throw new ApplicationException("모델 목록이 JSON이 아닙니다. 기본 URL을 확인하세요."); }
                if(list==null||list.data==null)throw new ApplicationException("모델 목록 응답에 data 배열이 없습니다.");
                var ids=list.data.Where(m=>m!=null).Select(m=>m.id).Where(x=>!String.IsNullOrWhiteSpace(x)).Distinct().ToArray();
                return new { ids=ids };
            }
            if(edit.action!="save") {
                var body=new Dictionary<string,object>{
                    {"model",edit.model},{"max_tokens",128},{"stream",edit.action=="stream"},
                    {"messages",new[]{new {role="user",content=edit.action=="tool"?"Call chai_ping once.":"Reply only OK."}}}
                };
                if(edit.action=="tool")body["tools"]=new[]{new {type="function",function=new {name="chai_ping",parameters=new {type="object",properties=new {}}}}};
                var response=Request(p,credentials,"chat/completions",body).GetAwaiter().GetResult();
                if (edit.action=="chat") {
                    Completion result;
                    try { result=Json.Deserialize<Completion>(response); }
                    catch (ArgumentException) { throw new ApplicationException("채팅 응답을 읽을 수 없습니다. API 형식을 확인하세요."); }
                    if (result==null||result.choices==null||!result.choices.Any(c=>c!=null&&c.message!=null&&!String.IsNullOrWhiteSpace(c.message.content)))
                        throw new ApplicationException("모델 응답에 내용이 없습니다. 모델 ID와 출력 한도를 확인하세요.");
                    return new {message="응답 테스트 성공 · "+edit.model};
                }
                bool ok=edit.action=="stream"?response.Contains("data:")&&response.Contains("\"delta\""):edit.action=="tool"&&response.Contains("\"tool_calls\"")&&response.Contains("\"chai_ping\"");
                if(!ok) throw new ApplicationException("응답에서 요청한 기능을 확인하지 못했습니다.");
                return new {ok=true};
            }
            p.secret=Seal(p,credentials);
        }
        if(edit.action!="save")throw new InvalidDataException();
        Save(data);
        return new {ok=true};
    }
    static void Reply(string text) {
        using(var output=new StreamWriter(Console.OpenStandardOutput(),Utf)) output.Write(text);
    }
    public static int Main(string[] args) {
        if(!Console.IsInputRedirected||!Console.IsOutputRedirected)return 1;
        try {
            if(args.Contains("--bootstrap")) {Bootstrap();return 0;}
            if(!args.Contains("--edit"))return 1;

            using(var input=new StreamReader(Console.OpenStandardInput(),Utf))
                Reply(Json.Serialize(Apply(Json.Deserialize<Edit>(input.ReadToEnd()))));
            return 0;
        } catch(HttpRequestException e) {
            var cause=e.InnerException;
            while (cause!=null && !(cause is WebException)) cause=cause.InnerException;
            var web=cause as WebException;
            var message="서버에 연결할 수 없습니다. 주소, 포트와 사내망 연결을 확인하세요.";
            if(web!=null) {
                switch(web.Status) {
                    case WebExceptionStatus.TrustFailure: message="서버 인증서를 신뢰할 수 없습니다. 인증서 이름과 사내 루트 인증서를 확인하세요."; break;
                    case WebExceptionStatus.SecureChannelFailure: message="TLS 연결 실패 · 서버의 TLS 1.2 지원과 인증서를 확인하세요."; break;
                    case WebExceptionStatus.NameResolutionFailure: message="서버 이름을 찾을 수 없습니다. 주소와 DNS를 확인하세요."; break;
                }
            }
            Reply(Json.Serialize(new {error=message}));
            return 1;
        } catch(TaskCanceledException) {
            Reply(Json.Serialize(new {error="서버가 25초 안에 응답하지 않았습니다."}));
            return 1;
        } catch(CryptographicException) {
            Reply(Json.Serialize(new {error="Windows 계정으로 인증 정보를 열 수 없습니다. 인증 정보 삭제를 선택하고 키를 다시 입력하세요."}));
            return 1;
        } catch(UnauthorizedAccessException) {
            Reply(Json.Serialize(new {error="resources/enterprise 폴더와 providers.json의 쓰기 권한을 확인하세요."}));
            return 1;
        } catch(IOException) {
            Reply(Json.Serialize(new {error="providers.json 파일을 읽거나 교체할 수 없습니다. 파일 잠금과 폴더 권한을 확인하세요."}));
            return 1;
        } catch(ApplicationException e) {
            Reply(Json.Serialize(new {error=e.Message}));
            return 1;
        } catch(Exception e) {
            Reply(Json.Serialize(new {error=e.GetType().Name}));
            return 1;
        }
    }
}
}
