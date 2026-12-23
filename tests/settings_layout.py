# 版权所有：波哥
import json
import mimetypes
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

from playwright.sync_api import expect, sync_playwright
from android_bridge import MOCK, HEADERS
from e2e import setting_group, setting_control, save_settings, reset_settings
from reading_tools import reading_mode

ROOT = Path(__file__).resolve().parents[1]
def open_settings(page):
    if page.locator('.reader').count():
        page.get_by_role('button', name='阅读设置', exact=True).click()
    elif page.viewport_size['width'] <= 760:
        page.locator('.mobile-nav').get_by_role('button', name='设置', exact=True).click()
    else:
        page.locator('.sidebar').get_by_role('button', name='阅读设置', exact=True).click()
    dialog = page.get_by_role('dialog', name='找到你的阅读节奏')
    expect(dialog).to_be_visible()
    return dialog


def group(page, name):
    page.get_by_role('tab', name=name, exact=True).click()


def metrics(page, dialog):
    result = dialog.evaluate('''d => {
        const s=getComputedStyle(d),b=d.getBoundingClientRect(),back=getComputedStyle(d,'::backdrop');
        return {background:s.backgroundColor,opacity:s.opacity,width:b.width,
            blur:back.getPropertyValue('backdrop-filter')||back.getPropertyValue('-webkit-backdrop-filter'),
            overflow:d.scrollWidth>d.clientWidth+1};
    }''')
    group(page, '文字')
    result.update(page.locator('.font-options').evaluate('''d=>{
        const r=[...d.querySelectorAll('button')].map(e=>e.getBoundingClientRect());
        return {fontWidths:r.map(b=>b.width),sameRow:r.every(b=>Math.abs(b.top-r[0].top)<1),fontGap:r[1].left-r[0].right};
    }'''))
    result['sliderAppearance'] = page.locator('#font-size').evaluate("e=>getComputedStyle(e).getPropertyValue('-webkit-appearance')")
    group(page, '配色')
    result.update(dialog.evaluate('''d=>{
        const r=[...d.querySelectorAll('.theme-options > button')].map(e=>e.getBoundingClientRect());
        return {themeGap:r[1].left-r[0].right,colorWidths:[...d.querySelectorAll('.color-options > label')].map(e=>e.getBoundingClientRect().width)};
    }'''))
    group(page, '指引线')
    result.update(page.locator('label:has(#guide-visible)').evaluate('''label=>{
        const input=label.querySelector('input'),range=document.createRange();range.selectNodeContents(label);range.setStartAfter(input);
        return {checkboxGap:range.getBoundingClientRect().left-input.getBoundingClientRect().right,checkboxAppearance:getComputedStyle(input).getPropertyValue('-webkit-appearance')};
    }'''))
    group(page, '文字')
    return result


def assert_quick_reading(page, name, output, web):
    page.get_by_role('button', name='阅读《山间的一日》', exact=True).click()
    band = page.locator('.reading-band')
    expect(band).to_be_visible()
    original_height = band.bounding_box()['height']
    page.get_by_role('button', name='开始', exact=True).click()
    page.wait_for_function("() => Number(document.querySelector('.reading-band').dataset.source)>2")
    page.get_by_role('button', name='快捷调整', exact=True).click()
    quick = page.get_by_role('region', name='快捷调整', exact=True)
    expect(quick).to_be_visible()
    assert abs(band.bounding_box()['height']-original_height)<1
    expect(page.get_by_role('button', name='停止', exact=True)).to_be_visible()
    page.get_by_role('button', name='提高阅读速度', exact=True).click()
    expect(page.get_by_label('当前阅读速度', exact=True)).to_have_text('260 字/分')
    expect(page.get_by_role('button', name='停止', exact=True)).to_be_visible()
    page.get_by_role('button', name='停止', exact=True).click()
    source = float(band.get_attribute('data-source'))
    page.get_by_role('button', name='增大字号', exact=True).click()
    expect(page.get_by_label('当前字号', exact=True)).to_have_text('37')
    assert abs(float(band.get_attribute('data-source'))-source)<.001
    page.get_by_role('button', name='回看一句', exact=True).click()
    assert float(band.get_attribute('data-source')) <= source
    expect(page.locator('.reader')).to_have_attribute('data-reviewing', 'true')
    expect(page.get_by_role('button', name='开始', exact=True)).to_be_visible()
    page.get_by_role('button', name='收起快捷调整', exact=True).click()
    expect(quick).to_have_count(0)
    page.get_by_role('button', name='开始', exact=True).click()
    page.locator('.reading-workspace').click(position={'x': 10, 'y': 20})
    expect(quick).to_be_visible()
    expect(page.get_by_role('button', name='开始', exact=True)).to_be_visible()
    if web:
        page.evaluate('''()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='positions')throw new DOMException('full','QuotaExceededError');return window.originalPut.apply(this,args);};}''')
        page.get_by_role('button', name='提高阅读速度', exact=True).click()
        page.get_by_role('button', name='提高阅读速度', exact=True).click()
        expect(page.locator('.save-status-global')).to_contain_text('尚未保存')
        expect(page.get_by_label('当前阅读速度', exact=True)).to_have_text('300 字/分')
        page.locator('.reader-title-button').click()
        expect(page.locator('.reading-tools-modal .save-status')).to_be_visible()
        page.evaluate('()=>{IDBObjectStore.prototype.put=window.originalPut;}')
        page.locator('.reading-tools-modal .save-status').get_by_role('button', name='重试保存', exact=True).click()
        expect(page.locator('.save-status')).to_have_count(0)
        page.get_by_role('button', name='关闭弹窗', exact=True).click()
    page.get_by_role('button', name='返回书架', exact=True).click()
    page.reload(); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='阅读《山间的一日》', exact=True).click()
    page.get_by_role('button', name='快捷调整', exact=True).click()
    expect(page.get_by_label('当前字号', exact=True)).to_have_text('37')
    expect(page.get_by_label('当前阅读速度', exact=True)).to_have_text('300 字/分' if web else '260 字/分')
    expect(quick).to_have_css('background-color', 'rgb(37, 46, 40)')
    page.screenshot(path=str(output / f'{name}-quick-night.png'))
    page.locator('.reader-title-button').click()
    expect(page.locator('.reading-tools-modal')).to_have_css('background-color', 'rgb(37, 46, 40)')
    page.get_by_role('button', name='关闭弹窗', exact=True).click()
    page.locator('.reader-mode-entry').click()
    mode = page.get_by_role('dialog', name='阅读方式', exact=True)
    mode.locator('.reader-mode-options').get_by_role('button', name='背诵', exact=True).click()
    expect(page.locator('.recitation-modal')).to_have_css('background-color', 'rgb(37, 46, 40)')
    expect(page.locator('.practice-footer')).to_have_css('background-color', 'rgb(37, 46, 40)')
    page.get_by_role('button', name='遮一部分', exact=True).click()
    expect(page.get_by_role('button', name='调整遮字', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='下一段', exact=True)).to_be_in_viewport()
    page.screenshot(path=str(output / f'{name}-practice-night.png'))
    page.get_by_role('button', name='收起练习，下次继续', exact=True).click()
    page.get_by_role('button', name='返回书架', exact=True).click()
    expect(page.locator('.continue-button')).to_contain_text('继续背诵')
    expect(page.locator('.continue-activity .progress-track')).to_have_count(0)
    print('PASS quick reading, latest-save retry, activity resume and night surfaces', name, flush=True)


def main():
    web = len(sys.argv) > 1
    url = sys.argv[1] if web else 'https://localhost'
    bundle = (ROOT / 'dist-native').resolve()
    script = '' if web else (ROOT / 'node_modules/@capacitor/android/capacitor/src/main/assets/native-bridge.js').read_text(encoding='utf-8')
    output = ROOT / 'artifacts/settings-layout'
    output.mkdir(parents=True, exist_ok=True)
    results = {}
    with sync_playwright() as p:
        for name in ['chromium', 'webkit']:
            browser = getattr(p, name).launch(headless=True)
            results[name] = {}
            for width, height in [(320, 568), (360, 780), (390, 844), (844, 390), (1024, 768)]:
                key = f'{width}x{height}'
                context = browser.new_context(viewport={'width': width, 'height': height}, service_workers='block')
                errors = []
                def resource(route):
                    parsed = urlparse(route.request.url)
                    path = (bundle / (unquote(parsed.path).lstrip('/') or 'index.html')).resolve()
                    if parsed.hostname != 'localhost' or not path.is_relative_to(bundle) or not path.is_file():
                        errors.append('Unexpected network request'); route.abort(); return
                    mime = {'.js': 'application/javascript', '.mjs': 'application/javascript', '.wasm': 'application/wasm'}.get(path.suffix)
                    route.fulfill(body=path.read_bytes(), content_type=mime or mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
                if not web:
                    context.route('**/*', resource)
                    context.add_init_script(MOCK + '\n' + script + '\n' + HEADERS)
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)))
                try:
                    page.goto(url); page.wait_for_load_state('networkidle')
                    dialog = open_settings(page)
                    geometry = metrics(page, dialog)
                    assert geometry['background'] == 'rgb(252, 252, 248)' and geometry['opacity'] == '1', geometry
                    assert geometry['blur'] == 'blur(5px)', geometry
                    assert geometry['sameRow'] and not geometry['overflow'], geometry
                    assert max(geometry['fontWidths']) - min(geometry['fontWidths']) < 1, geometry
                    assert max(geometry['colorWidths']) - min(geometry['colorWidths']) < 1, geometry
                    assert abs(geometry['fontGap'] - 10) < 1 and abs(geometry['themeGap'] - (13 if width <= 760 else 15)) < 1, geometry
                    assert geometry['checkboxGap'] >= 8, geometry
                    assert geometry['checkboxAppearance'] == 'none' and geometry['sliderAppearance'] == 'none', geometry
                    assert page.locator('#peripheral-fade').count() == 0, '上下边缘渐隐已移除'
                    yahei = page.get_by_role('button', name='雅黑 端正清晰')
                    expect(yahei).to_be_visible()
                    yahei.click()
                    expect(yahei).to_have_attribute('aria-pressed', 'true')
                    assert 'Microsoft YaHei' in page.locator('.multiline-preview').evaluate('e=>getComputedStyle(e).fontFamily')
                    page.get_by_role('button', name='楷体 笔墨之间').click()
                    expect(page.get_by_role('button', name='楷体 笔墨之间')).to_have_attribute('aria-pressed', 'true')
                    slider = page.get_by_role('slider', name='字体大小')
                    for size in ['48', '64']:
                        slider.fill(size)
                        expect(page.locator('.multiline-preview')).to_have_css('font-size', size+'px')
                        assert not dialog.evaluate('(e)=>e.scrollWidth>e.clientWidth+1')
                    page.screenshot(path=str(output / f'{name}-{key}-actual-font.png'))
                    slider.fill('34')
                    assert slider.evaluate("e=>parseFloat(e.style.getPropertyValue('--range-fill'))") > 0
                    slider.focus(); page.keyboard.press('ArrowRight'); expect(slider).to_have_value('35')
                    group(page, '指引线')
                    checkbox = setting_control(page, '#guide-visible')
                    checkbox.uncheck(); expect(checkbox).not_to_be_checked()
                    checkbox.check(); expect(checkbox).to_be_checked()
                    group(page, '配色')
                    page.get_by_role('button', name='夜读', exact=True).click()
                    finish = page.get_by_role('button', name='保存设置', exact=True)
                    finish.scroll_into_view_if_needed(); expect(finish).to_be_in_viewport()
                    finish.click(); expect(dialog).to_have_count(0)
                    expect(page.locator('.app-root')).to_have_attribute('data-theme', 'dark')
                    expect(page.locator('meta[name="theme-color"]')).to_have_attribute('content', '#202722')
                    page.reload(); page.wait_for_load_state('networkidle')
                    dialog = open_settings(page)
                    expect(page.get_by_role('slider', name='字体大小')).to_have_value('35')
                    expect(page.get_by_role('button', name='楷体 笔墨之间')).to_have_attribute('aria-pressed', 'true')
                    expect(dialog).to_have_css('background-color', 'rgb(37, 46, 40)')
                    expect(page.locator('.settings-footer')).to_have_css('background-color', 'rgb(37, 46, 40)')
                    group(page, '配色')
                    expect(page.get_by_role('button', name='夜读', exact=True)).to_have_attribute('aria-pressed', 'true')
                    page.screenshot(path=str(output / f'{name}-{key}-night.png'))
                    page.get_by_role('button', name='关闭弹窗', exact=True).click()
                    if width == 390:
                        assert_quick_reading(page, name, output, web)
                    assert not errors, errors
                    results[name][key] = geometry
                    print('PASS settings groups, true font preview, night theme and persistence', name, key, flush=True)
                finally:
                    context.close()
            browser.close()
    for key, chrome in results['chromium'].items():
        safari = results['webkit'][key]
        for prop in ['width', 'fontGap', 'themeGap', 'checkboxGap']:
            assert abs(chrome[prop] - safari[prop]) < 1, (key, prop, chrome[prop], safari[prop])
        assert all(abs(a - b) < 1 for a, b in zip(chrome['fontWidths'], safari['fontWidths'])), key
    (output / 'results.json').write_text(json.dumps({'copyright': '版权所有：波哥', 'status': 'passed', 'mode': 'web' if web else 'native-mock', 'engines': results}, ensure_ascii=False, indent=2), encoding='utf-8')
    print('PASS Chromium/WebKit settings geometry parity')


if __name__ == '__main__':
    main()
