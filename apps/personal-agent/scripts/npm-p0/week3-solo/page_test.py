"""Exercise the offline review transitions in a temporary Chrome profile with synthetic data only."""
from pathlib import Path
import subprocess
import tempfile
import sys

PAGE = Path(__file__).resolve().parents[3] / "experiments/npm-p0/week-3-closeout/w3s-1/review.html"
TEST = """
<script>
(async()=>{
try{
 const check=(ok,key)=>{if(!ok)throw Error(key)};
 get('demo').click();
 check(!get('hint')&&get('finish').disabled,'blind');
 get('reveal').click();
 check(!get('hint'),'empty');
 const p=deck.items[0];
 const fields=()=>[...get('form').querySelectorAll('select,textarea')];
 const fill=values=>fields().forEach((el,i)=>{el.value=values[i];el.oninput()});
 const downloads=[];
 download=(name,data)=>{downloads.push([name,data]);dirty=false};
 const first=['verified','complete','relevant','passed','manual evidence'];
 const final=['versions','scope','passed','independent basis','limitations','[]','none','','agreement','owner'];
 fill(first);get('reveal').click();
 check(get('hint')&&answers[0].blind.outcome==='passed','reveal');
 fill(final);get('approve').click();
 check(answers[0].review==='signed'&&get('finish').disabled,'demo');
 get('save').click();
 load({batch:'w3s-1',mode:'demo',items:[p]});
 async function resume(raw){await get('resume').onchange({target:{files:[new File([raw],'test.json')]}})}
 await resume(downloads[0][1].replace(p.input,'changed'));
 check(!get('hint'),'stale');
 await resume(downloads[0][1]);check(get('hint')&&answers[0].review==='signed','resume');
 fields()[0].oninput();check(!answers[0].at&&answers[0].review==='pending','edit');
 dirty=false;
 load({batch:'w3s-1',mode:'formal',items:Array.from({length:24},(_,i)=>({...p,caseId:'sample'+i}))});
 for(let i=0;i<24;i++){
  active=i;show();fill(first);get('reveal').click();fill(final);get('approve').click()
 }
 get('finish').click();
 check(downloads[1][0]==='labels.jsonl'&&downloads[1][1].trim().split('\\n').length===24,'export');
 fields()[2].value='regression';fields()[2].oninput();get('approve').click();
 check(get('finish').disabled,'dispute');
 dirty=false;document.body.textContent='PASS-solo'
}catch(e){document.body.textContent='FAIL '+e}
})();
</script>"""
with tempfile.TemporaryDirectory() as folder:
    f = Path(folder) / "review.html"
    f.write_text(PAGE.read_text(encoding="utf8").replace("</body>", TEST + "</body>"), encoding="utf8")
    result = subprocess.run([sys.argv[1], "--headless", "--no-first-run", "--disable-background-networking",
                             "--disable-extensions", "--disable-sync", "--user-data-dir="+str(Path(folder)/"profile"),
                             "--virtual-time-budget=3500", "--dump-dom", f.as_uri()], capture_output=True, timeout=60)
    print(result.returncode, result.stdout[-100:])
    if result.returncode or b"<body>PASS-solo</body>" not in result.stdout:
        raise SystemExit(1)
