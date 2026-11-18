import { expect, test } from 'bun:test';
import { customModelsPage } from '../src/custom_models_page';

test('saved model reselect form confirms and posts the precise tuple', async () => {
  const scripts = [...customModelsPage().matchAll(/<script>([\s\S]*?)<\/script>/g)];
  class Element {
    innerHTML = ''; textContent = ''; value = ''; disabled = false; onclick?: () => void;
    children: Element[] = []; querySelectorAll() { return []; } appendChild(el: Element) { this.children.push(el); }
  }
  const elements = new Map<string, Element>();
  const document = { getElementById(id:string) { if (!elements.has(id)) elements.set(id,new Element()); return elements.get(id)!; }, createElement() { return new Element(); } };
  const calls: Array<{url:string; body:any}> = [];
  const fetch = async (url:string, init?:RequestInit) => {
    if (init) { calls.push({url,body:JSON.parse(String(init.body))}); return {ok:true,json:async()=>({ok:true,cleared:true})}; }
    return {ok:true,json:async()=>({routes:[{id:'my/saved',name:'Saved',version:1,enabled:true,mode:'cross-model',candidates:[]}],accounts:[],providers:[],models:{},proxyPort:8788})};
  };
  new Function('document','fetch','navigator','confirm',scripts[1]![1]!)(document,fetch,{clipboard:{}},()=>true);
  await new Promise(resolve=>setTimeout(resolve,0));
  document.getElementById('list').children[0]!.onclick!();
  expect(document.getElementById('editor').innerHTML).toContain('完整会话 ID');
  document.getElementById('reselectProject').value='local-default';
  document.getElementById('reselectSession').value='session-1';
  document.getElementById('reselect').onclick!();
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(calls).toEqual([{url:'/api/my-models/reselect',body:{routeId:'my/saved',project:'local-default',session:'session-1'}}]);
  expect(document.getElementById('reselectResult').textContent).toContain('已清除绑定');
});

test('rendered scripts compile and New model opens the editor', async () => {
  const html = customModelsPage();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts.length).toBe(2);
  for (const match of scripts) expect(() => new Function(match[1]!)).not.toThrow();
  class Element {
    innerHTML = ''; textContent = ''; value = ''; disabled = false;
    onclick?: () => void;
    querySelectorAll() { return []; }
    appendChild() {}
  }
  const elements = new Map<string, Element>();
  const document = {
    getElementById(id: string) { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id)!; },
    createElement() { return new Element(); },
  };
  const fetch = async () => ({ ok: true, json: async () => ({ routes: [], accounts: [], providers: ['opencode-go'], models: { 'opencode-go': ['example'] }, proxyPort: 8788 }) });
  new Function('document', 'fetch', 'navigator', scripts[1]![1]!)(document, fetch, { clipboard: { writeText: async () => {} } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(typeof document.getElementById('newRoute').onclick).toBe('function');
  document.getElementById('newRoute').onclick!();
  const editor = document.getElementById('editor').innerHTML;
  expect(editor).toContain('逻辑 ID');
  expect(editor).toContain('候选 1');
  expect(editor).toContain('id="save"');
});
