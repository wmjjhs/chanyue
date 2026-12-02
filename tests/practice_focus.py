# 版权所有：波哥
import copy
import json
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from e2e import upload, close_import, assert_reader_layout, setting_control, save_settings
from reading_tools import open_tools, source, reading_mode
from backup_practice import open_backup, export, choose

ROOT = Path(__file__).resolve().parents[1]


def mode(page, value):
    reading_mode(page, value)


def practice_range(page):
    details = page.locator('.practice-range-settings')
    if details.get_attribute('open') is None:
        details.locator('summary').click()
    expect(page.get_by_label('练习分段', exact=True)).to_be_visible()


def saved_state(page, title):
    return page.evaluate('''title=>new Promise((resolve,reject)=>{const r=indexedDB.open('chanyue-library');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,tx=db.transaction(['books','positions']);const b=tx.objectStore('books').getAll();b.onsuccess=()=>{const book=b.result.find(b=>b.title===title);const q=tx.objectStore('positions').get(book.id);q.onsuccess=()=>resolve({...book,...q.result});};tx.oncomplete=()=>db.close();};})''',title)


def assert_practice_footer(page):
    panel = page.get_by_role('dialog', name='小段背诵')
    expect(panel.locator('.modal-heading')).to_be_in_viewport(ratio=1)
    for label in ['前一段', '下一段', '收起练习，下次继续', '结束并返回阅读']:
        expect(panel.get_by_role('button', name=label, exact=True)).to_be_in_viewport(ratio=1)
    expect(panel.locator('.practice-reveal')).to_be_in_viewport(ratio=1)
    assert panel.locator('.practice-body').evaluate('(e)=>e.clientHeight>0')
    assert panel.evaluate('(e)=>e.scrollHeight<=e.clientHeight+1 && e.scrollWidth<=e.clientWidth+1')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')


def assert_partial_mask(page, engine, original):
    panel = page.get_by_role('dialog', name='小段背诵')
    text = page.locator('.practice-text')
    finish = page.get_by_role('button', name='收起练习，下次继续', exact=True)
    toggle = page.locator('.practice-mask-toggle')
    page.get_by_role('button', name='遮一部分', exact=True).click()
    expect(text).to_have_text('甲＿文＿。还＿一＿。')
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    expect(page.locator('.practice-mask-summary')).to_contain_text('留1字 · 遮1字')
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    page.get_by_role('button', name='调整遮字', exact=True).click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    expect(page.get_by_label('每次保留字数')).to_have_value('1')
    expect(page.get_by_label('每次遮住字数')).to_have_value('1')
    for label, visible, hidden, masked in [
        ('轻松', 2, 1, '甲段＿字。还＿一句。'),
        ('均衡', 1, 1, '甲＿文＿。还＿一＿。'),
        ('挑战', 1, 2, '甲＿＿字。＿＿一＿。'),
    ]:
        preset = page.get_by_role('button', name=f'{label}：留{visible}字，遮{hidden}字', exact=True)
        preset.click()
        expect(finish).to_be_enabled()
        expect(preset).to_have_attribute('aria-pressed', 'true')
        expect(text).to_have_text(masked)
        assert saved_state(page, '固定段落')['practice']['partialMask'] == {'visible': visible, 'hidden': hidden}
    page.get_by_label('每次保留字数').select_option('2')
    expect(finish).to_be_enabled()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    expect(page.locator('.practice-mask-presets [aria-pressed="true"]')).to_have_count(0)
    expect(page.locator('.practice-mask-example')).to_contain_text('留2字，再遮2字')
    page.get_by_role('button', name='完成调整', exact=True).click()
    expect(toggle).to_be_focused()
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    page.get_by_role('button', name='提示本段', exact=True).click()
    expect(text).to_have_text('甲段文字。还有一句。')
    page.get_by_role('button', name='收起提示', exact=True).click()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    page.get_by_role('button', name='第1段，点击揭示', exact=True).click()
    expect(text).to_have_text('甲段文字。还有一句。')
    page.get_by_role('button', name='收起提示', exact=True).click()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    for width, height in [(320, 568), (390, 844), (844, 390)]:
        page.set_viewport_size({'width': width, 'height': height})
        page.locator('.practice-body').evaluate('(e)=>{e.scrollTop=0}')
        assert_practice_footer(page)
        expect(text).to_be_in_viewport()
        page.get_by_role('button', name='调整遮字', exact=True).click()
        page.get_by_label('每次遮住字数').scroll_into_view_if_needed()
        assert_practice_footer(page)
        boxes = page.locator('.practice-mask-counts select, .practice-mask-presets button').evaluate_all('(els)=>els.map(e=>e.getBoundingClientRect().height)')
        assert all(size >= 44 for size in boxes), boxes
        done = page.get_by_role('button', name='完成调整', exact=True)
        done.scroll_into_view_if_needed()
        expect(done).to_be_in_viewport(ratio=1)
        assert_practice_footer(page)
        done.click()
        expect(page.locator('.practice-mask-options')).to_have_count(0)
        expect(page.locator('.practice-mask-summary')).to_contain_text('留2字 · 遮2字')
        page.locator('.practice-body').evaluate('(e)=>{e.scrollTop=0}')
        page.screenshot(path=str(ROOT / 'artifacts' / f'partial-mask-{engine}-{width}x{height}.png'))
    page.set_viewport_size({'width': 390, 'height': 844})
    practice_range(page)
    page.get_by_label('练习分段').select_option('sentence')
    expect(finish).to_be_enabled()
    page.get_by_label('练习分段').select_option('paragraph')
    expect(finish).to_be_enabled()
    page.get_by_role('button', name='留句首', exact=True).click()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    page.get_by_role('button', name='遮一部分', exact=True).click()
    expect(finish).to_be_enabled()
    assert source(page) == original
    finish.click()
    page.get_by_role('button', name='返回书架', exact=True).click()
    page.reload(); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='阅读《固定段落》', exact=True).click()
    expect(panel).to_be_visible()
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    expect(page.locator('.practice-mask-summary')).to_contain_text('留2字 · 遮2字')
    page.get_by_role('button', name='调整遮字', exact=True).click()
    expect(page.get_by_label('每次保留字数')).to_have_value('2')
    expect(page.get_by_label('每次遮住字数')).to_have_value('2')
    page.get_by_role('button', name='完成调整', exact=True).click()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    assert source(page) == original
    page.get_by_role('button', name='全遮', exact=True).click()
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    page.get_by_role('button', name='遮一部分', exact=True).click()
    expect(text).to_have_text('甲段＿＿。还有＿＿。')
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    page.get_by_role('button', name='看全文', exact=True).click()
    expect(finish).to_be_enabled()
    expect(page.get_by_role('button', name='提示本段', exact=True)).to_be_disabled()
    page.get_by_role('button', name='全遮', exact=True).click(); expect(finish).to_be_enabled()
    page.locator('.practice-hint-options summary').click()
    expect(page.get_by_role('button', name='提示一个字', exact=True)).to_be_visible()
    masked = text.inner_text()
    page.get_by_role('button', name='提示一个字', exact=True).click()
    assert text.inner_text().startswith('甲') and text.inner_text() != masked
    page.get_by_role('button', name='提示一句', exact=True).click()
    expect(text).to_contain_text('甲段文字。')
    page.get_by_role('button', name='清除临时提示', exact=True).click(); expect(text).to_have_text(masked)
    page.get_by_role('button', name='再练一次', exact=True).click(); expect(finish).to_be_enabled()
    assert saved_state(page, '固定段落')['practice']['reviews'][0]['rating'] == 'again'
    page.get_by_role('button', name='已掌握', exact=True).click(); expect(finish).to_be_enabled()
    assert saved_state(page, '固定段落')['practice']['reviews'][0]['rating'] == 'known'
    page.locator('.practice-hint-options summary').click()
    page.get_by_role('button', name='看全文', exact=True).click(); expect(finish).to_be_enabled()
    print('PASS', engine, 'collapsed mask settings, presets, custom intervals, footer reveal, per-sentence cues, reachable small-screen actions and restored preferences', flush=True)


def run(context, engine, url):
    page=context.new_page(); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(url);page.wait_for_load_state('networkidle')
    paragraphs=['甲段文字。还有一句。','乙段承接。','丙段继续。','丁段结束。']
    upload(page,'固定段落.txt','\n'.join(paragraphs).encode());close_import(page)
    page.get_by_role('button',name='阅读《固定段落》',exact=True).click()
    original=source(page)
    mode(page,'practice')
    assert_partial_mask(page, engine, original)
    expect(page.locator('.practice-text')).to_have_text(paragraphs[0])
    page.get_by_role('button',name='下一段',exact=True).click();expect(page.locator('.practice-text')).to_have_text(paragraphs[1])
    page.get_by_role('button',name='连同前段练',exact=True).click()
    practice_range(page)
    expect(page.get_by_label('练习段数')).to_have_value('2')
    page.locator('.practice-range-settings summary').click()
    expect(page.locator('.practice-sentence')).to_have_count(2)
    expect(page.locator('.practice-text')).to_contain_text(paragraphs[0])
    page.get_by_role('button',name='下一段',exact=True).click()
    expect(page.locator('.practice-text')).to_contain_text(paragraphs[2])
    page.get_by_role('button',name='全遮',exact=True).click()
    expect(page.get_by_role('button',name='收起练习，下次继续')).to_be_enabled()
    assert paragraphs[2] not in page.locator('.practice-text').inner_text()
    state=saved_state(page,'固定段落');assert state['practice']['span']==2 and state['practice']['mask']=='hidden'
    assert source(page)==original
    saved_source=state['practice']['source']
    for w,h in [(320,568),(844,390),(1440,900)]:
        page.set_viewport_size({'width':w,'height':h})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert saved_state(page,'固定段落')['practice']['source']==saved_source
    page.set_viewport_size({'width':390,'height':844})
    page.get_by_role('button',name='第1段，点击揭示',exact=True).click()
    expect(page.locator('.practice-text')).to_contain_text(paragraphs[2])
    page.get_by_role('button',name='收起练习，下次继续').click()
    page.get_by_role('button',name='返回书架').click();page.reload();page.wait_for_load_state('networkidle')
    page.get_by_role('button',name='阅读《固定段落》',exact=True).click()
    expect(page.get_by_role('dialog',name='小段背诵')).to_be_visible()
    expect(page.get_by_role('button',name='全遮',exact=True)).to_have_attribute('aria-pressed','true')
    assert paragraphs[2] not in page.locator('.practice-text').inner_text()
    assert saved_state(page,'固定段落')['practice']['source']==saved_source
    page.screenshot(path=str(ROOT/'artifacts'/f'fixed-practice-{engine}.png'))
    page.evaluate('''()=>{window.__statePut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...a){if(this.name==='positions')throw new DOMException('full','QuotaExceededError');return window.__statePut.apply(this,a);};}''')
    page.get_by_role('button',name='看全文',exact=True).click();expect(page.get_by_role('alert')).to_contain_text('尚未保存')
    expect(page.get_by_role('button', name='收起练习，下次继续', exact=True)).to_be_disabled()
    for width, height in [(320, 568), (844, 390)]:
        page.set_viewport_size({'width': width, 'height': height})
        assert_practice_footer(page)
        expect(page.get_by_role('button', name='重试保存练习', exact=True)).to_be_in_viewport(ratio=1)
        expect(page.get_by_role('button', name='放弃本次记录并关闭', exact=True)).to_be_in_viewport(ratio=1)
    page.set_viewport_size({'width': 390, 'height': 844})
    page.keyboard.press('Escape');expect(page.get_by_role('dialog',name='小段背诵')).to_be_visible()
    page.get_by_role('button', name='关闭弹窗', exact=True).click()
    expect(page.get_by_role('dialog', name='小段背诵')).to_be_visible()
    assert saved_state(page,'固定段落')['practice']['mask']=='hidden'
    page.evaluate('()=>{IDBObjectStore.prototype.put=window.__statePut;}')
    page.get_by_role('button',name='重试保存练习').click();expect(page.get_by_role('alert')).to_have_count(0)
    expect(page.get_by_role('button',name='收起练习，下次继续')).to_be_enabled()
    page.get_by_role('button',name='收起练习，下次继续').click()
    mode(page,'reciting')
    expect(page.get_by_role('button',name='开始',exact=True)).to_be_visible()
    page.get_by_role('button',name='阅读设置',exact=True).click()
    setting_control(page, '#font-size').fill('38')
    save_settings(page)
    expect(page.locator('.reading-band')).to_have_css('font-size','38px')
    before=source(page);open_tools(page);page.get_by_role('button',name='进入专注阅读').click()
    expect(page.locator('.reader-header')).not_to_be_visible();expect(page.locator('.v2-controls')).not_to_be_visible()
    expect(page.get_by_role('button',name='显示操作区',exact=True)).to_be_in_viewport()
    assert source(page)==before
    page.screenshot(path=str(ROOT/'artifacts'/f'focus-{engine}.png'))
    for w,h in [(844,390),(320,568)]:
        page.set_viewport_size({'width':w,'height':h});expect(page.get_by_role('button',name='显示操作区',exact=True)).to_be_in_viewport()
        assert source(page)==before
    page.keyboard.press('Escape');expect(page.locator('.reader-title-button')).to_be_focused()
    page.set_viewport_size({'width':390,'height':844});assert_reader_layout(page)
    page.get_by_role('button',name='开始',exact=True).click();page.wait_for_timeout(100)
    open_tools(page);page.get_by_role('button',name='进入专注阅读').click()
    starting=source(page);page.wait_for_timeout(450);assert source(page)>starting,'进入专注应恢复被打断的阅读'
    expect(page.get_by_role('button',name='暂停',exact=True)).to_be_in_viewport()
    page.get_by_role('button',name='显示操作区',exact=True).click()
    expect(page.get_by_role('button',name='停止',exact=True)).to_be_visible()
    page.get_by_role('button',name='返回书架').click()
    upload(page,'另一书.txt','其他正文不应继承本书偏好。'.encode());close_import(page)
    page.get_by_role('button',name='阅读《另一书》',exact=True).click()
    assert page.locator('.reading-band').evaluate('(e)=>getComputedStyle(e).fontSize')!='38px'
    assert saved_state(page, '另一书').get('practice') is None
    page.get_by_role('button',name='返回书架').click()
    page.get_by_role('button',name='管理《固定段落》',exact=True).click()
    page.get_by_label('书籍名称',exact=True).fill('记住的书')
    page.get_by_role('button',name='保存书名',exact=True).click()
    page.get_by_role('button',name='阅读《记住的书》',exact=True).click()
    expect(page.locator('.reading-band')).to_have_css('font-size','38px')
    assert saved_state(page,'记住的书')['readingPreference']['mode']=='reciting'
    expect(page.locator('.reader-mode-entry')).to_contain_text('阅读')
    mode(page,'practice')
    assert saved_state(page,'记住的书')['practice']['source']==saved_source
    page.get_by_role('button',name='收起练习，下次继续').click();page.get_by_role('button',name='返回书架').click()
    open_backup(page);backup=export(page)
    entry=next(e for e in backup['books'] if e['book']['title']=='记住的书')
    assert entry['book']['practice']['source']==saved_source and entry['book']['readingPreference']['mode']=='practice'
    assert entry['book']['practice']['partialMask'] == {'visible': 2, 'hidden': 2}
    incoming=copy.deepcopy(backup);incoming['books']=[entry];entry['book']['title']='备份恢复练习'
    choose(page,incoming);page.get_by_role('button',name='确认恢复，不覆盖原书').click();expect(page.locator('.tools-notice')).to_contain_text('已新增 1 本')
    page.get_by_role('button',name='关闭弹窗').click()
    restored = page.locator('.book-card').filter(has_text='备份恢复练习').first.locator('.book-title').inner_text()
    page.get_by_role('button',name=f'阅读《{restored}》',exact=True).click()
    expect(page.get_by_role('dialog',name='小段背诵')).to_be_visible()
    assert saved_state(page,restored)['practice']['source']==saved_source
    page.get_by_role('button', name='遮一部分', exact=True).click()
    expect(page.locator('.practice-mask-options')).to_have_count(0)
    expect(page.locator('.practice-mask-summary')).to_contain_text('留2字 · 遮2字')
    page.get_by_role('button', name='调整遮字', exact=True).click()
    expect(page.get_by_label('每次保留字数')).to_have_value('2')
    expect(page.get_by_label('每次遮住字数')).to_have_value('2')
    page.get_by_role('button', name='完成调整', exact=True).click()
    assert saved_state(page, restored)['practice']['partialMask'] == {'visible': 2, 'hidden': 2}
    retained = saved_state(page, restored)['practice']
    page.get_by_role('button',name='结束并返回阅读',exact=True).click()
    expect(page.get_by_role('dialog',name='小段背诵')).to_have_count(0)
    assert saved_state(page,restored)['readingPreference']['mode']=='reading'
    assert saved_state(page,restored)['practice']==retained
    page.get_by_role('button',name='返回书架').click();page.reload();page.wait_for_load_state('networkidle')
    page.get_by_role('button',name=f'阅读《{restored}》',exact=True).click()
    expect(page.get_by_role('dialog',name='小段背诵')).to_have_count(0)
    mode(page,'practice');assert saved_state(page,restored)['practice']==retained
    page.get_by_role('button',name='收起练习，下次继续').click();page.get_by_role('button',name='返回书架').click()
    long='字'*4100+'终于结尾。'
    upload(page,'完整长段.txt',long.encode());close_import(page)
    page.get_by_role('button',name='阅读《完整长段》',exact=True).click();mode(page,'practice')
    parts=[]
    for i in range(3):
        parts.append(page.locator('.practice-text').inner_text())
        if i < 2:
            body = page.locator('.practice-body')
            body.evaluate('(e)=>{e.scrollTop=e.scrollHeight}')
            assert body.evaluate('(e)=>e.scrollTop>0')
            assert page.locator('.practice-text').evaluate('(e)=>e.scrollHeight<=e.clientHeight+1')
            assert_practice_footer(page)
            page.get_by_role('button', name='下一段', exact=True).click()
            expect(page.get_by_role('button', name='收起练习，下次继续')).to_be_enabled()
            assert body.evaluate('(e)=>e.scrollTop===0')
    assert ''.join(parts)==long
    expect(page.get_by_role('button',name='下一段',exact=True)).to_be_disabled()
    page.get_by_role('button',name='收起练习，下次继续').click();page.get_by_role('button',name='返回书架').click()
    upload(page,'重试版本.txt','保存失败恢复后不应回滚方式。'.encode());close_import(page)
    page.evaluate('''()=>{window.__prefPut=IDBObjectStore.prototype.put;window.__failedPreference=false;IDBObjectStore.prototype.put=function(...a){if(this.name==='positions' && a[0].readingPreference && !window.__failedPreference){window.__failedPreference=true;throw new DOMException('full','QuotaExceededError');}return window.__prefPut.apply(this,a);};}''')
    page.get_by_role('button',name='阅读《重试版本》',exact=True).click()
    page.wait_for_function('window.__failedPreference')
    page.evaluate('()=>{IDBObjectStore.prototype.put=window.__prefPut;}')
    mode(page,'practice');expect(page.get_by_role('button',name='收起练习，下次继续')).to_be_enabled()
    page.get_by_role('button',name='收起练习，下次继续').click();page.get_by_role('button',name='返回书架').click()
    open_backup(page);snapshot=export(page)
    state=next(e['book'] for e in snapshot['books'] if e['book']['title']=='重试版本')
    assert state['readingPreference']['mode']=='practice' and state['practice']['source']==0
    assert saved_state(page,'重试版本')['readingPreference']['mode']=='practice'
    page.get_by_role('button',name='关闭弹窗').click();page.reload();page.wait_for_load_state('networkidle')
    page.get_by_role('button',name='阅读《重试版本》',exact=True).click();expect(page.get_by_role('dialog',name='小段背诵')).to_be_visible()
    assert not errors,errors
    print('PASS',engine,'fixed paragraphs, connect previous, complete long text, persisted/restarted/isolated/bookmarked preferences, backup roundtrip, failure retry, focus restore/resize/continue, no reading progress changes',flush=True)
    page.close()


def main():
    url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:4175'
    with sync_playwright() as p:
        for engine,device in [(p.chromium,'Pixel 7'),(p.webkit,'iPhone 13')]:
            browser=engine.launch(headless=True);context=browser.new_context(**p.devices[device],service_workers='block')
            try:run(context,engine.name,url)
            finally:context.close();browser.close()
    (ROOT/'artifacts/practice-focus-result.json').write_text(json.dumps({'copyright':'版权所有：波哥','status':'passed','engines':['chromium','webkit']}),encoding='utf-8')


if __name__=='__main__':main()
