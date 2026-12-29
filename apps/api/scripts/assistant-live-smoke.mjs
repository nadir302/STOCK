const base = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
const model = process.env.OLLAMA_MODEL || 'qwen2.5:1.5b';
const prompt = "You are StockFlow assistant. User asks: 'montre les risques de stock'. Tool result says lowStockRiskCount=2. Answer briefly in French.";
const res = await fetch(`${base}/api/generate`, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ model, prompt, stream:false, options:{temperature:0.1,num_predict:80} }) });
if(!res.ok) { console.log('FAIL', res.status); process.exit(1); }
const data = await res.json();
console.log('OK');
console.log(String(data.response||'').slice(0,300));
