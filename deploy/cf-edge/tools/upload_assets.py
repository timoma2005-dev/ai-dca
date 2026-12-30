import os,json,base64,mimetypes,blake3,requests,subprocess,uuid
D='static'; ACC='17e56de27638d3a5e0cde2b9cf4f6422'
man={}
for r,_,ns in os.walk(D):
  for n in ns:
    p=os.path.join(r,n); b=open(p,'rb').read()
    ext=os.path.splitext(p)[1][1:]
    h=blake3.blake3(base64.b64encode(b)+ext.encode()).hexdigest()[:32]
    man['/'+os.path.relpath(p,D)]={'hash':h,'size':len(b)}
bypath={v['hash']:k for k,v in man.items()}
out=subprocess.run(['curl','-s','-X','POST',f'https://api.cloudflare.com/client/v4/accounts/{ACC}/workers/scripts/ai-dca-cn-edge/assets-upload-session','-H','content-type: application/json','--data-binary','@-'],input=json.dumps({'manifest':man}).encode(),capture_output=True).stdout
j=json.loads(out); assert j.get('success'),out[:500]
res=j['result']; jwt=res['jwt']; buckets=res.get('buckets') or []
print('buckets',len(buckets),sum(len(b) for b in buckets))
last=None
for bk in buckets:
  files={}
  for h in bk:
    p=D+bypath[h]
    files[h]=(h, base64.b64encode(open(p,'rb').read()), mimetypes.guess_type(p)[0] or 'application/null')
  r=requests.post(f'https://cf-assets-relay.clar2866.workers.dev/client/v4/accounts/{ACC}/workers/assets/upload?base64=true',headers={'x-jwt':jwt},files=files,timeout=120)
  print(r.status_code, r.text[:150]); last=r
