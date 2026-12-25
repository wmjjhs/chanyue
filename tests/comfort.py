# 版权所有：波哥
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from e2e import upload, close_import, assert_reader_layout, position, setting_control, save_settings, open_page_drawer

ARTIFACTS = Path(__file__).resolve().parents[1] / 'artifacts'
AMBIENCE = {item['kind']: item for item in json.loads((ARTIFACTS.parent / 'assets/ambience/sources.json').read_text(encoding='utf-8'))['items']}
PROBE = '''(() => {
    const Native = window.AudioContext;
    window.__audioContexts = [];
    if(typeof Native!=='function')return;
    window.AudioContext = class extends Native {
        constructor(...args) {
            super(...args); this.probeSources=[]; this.probeGains=[];
            window.__audioContexts.push(this);
        }
        createBufferSource() {
            const source=super.createBufferSource(), info={source,started:false,ended:false};
            this.probeSources.push(info);
            const start=source.start.bind(source);
            source.start=(...args)=>{info.started=true;return start(...args);};
            source.addEventListener('ended',()=>{info.ended=true;});
            return source;
        }
        createGain() {
            const gain=super.createGain(), ramp=gain.gain.linearRampToValueAtTime.bind(gain.gain);
            gain.probeFadeEnd=0;
            gain.gain.linearRampToValueAtTime=(value,end)=>{gain.probeFadeEnd=end;return ramp(value,end);};
            this.probeGains.push(gain);return gain;
        }
    };
})()'''


def install_audio_probe(context):
    context.add_init_script(PROBE)


def active_count(page):
    return page.evaluate('window.__audioContexts.reduce((n,c)=>n+(c.state==="running"?c.probeSources.filter(s=>s.started&&!s.ended).length:0),0)')


def wait_audio(page, active):
    page.wait_for_function('''active=>{
        const n=window.__audioContexts.reduce((n,c)=>n+(c.state==='running'?c.probeSources.filter(s=>s.started&&!s.ended).length:0),0);
        return active?n===1:n===0;
    }''', arg=active, timeout=15000)


def wait_audio_fade(page):
    page.wait_for_function('''()=>{
        const c=window.__audioContexts.at(-1),g=c?.probeGains.at(-1);
        return c?.state==='running'&&g&&c.currentTime>=g.probeFadeEnd+0.05;
    }''', timeout=15000)


def assert_ambience(page, engine, loop_check=False):
    page.get_by_role('button', name='阅读设置', exact=True).click()
    expect(setting_control(page, '#ambient-enabled')).not_to_be_checked()
    expect(setting_control(page, '#ambient-volume')).to_have_value('20')
    expect(setting_control(page, '#ambient-continue')).to_be_checked()
    setting_control(page, '#ambient-enabled').check()
    assert page.evaluate('window.__audioContexts.length') == 0
    save_settings(page)
    assert active_count(page) == 0
    before = position(page)
    page.get_by_role('button', name='开始', exact=True).click()
    if not page.evaluate('typeof window.AudioContext==="function"'):
        page.wait_for_timeout(300)
        assert position(page) > before
        page.get_by_role('button', name='阅读设置', exact=True).click()
        expect(setting_control(page, '.ambient-status')).to_have_attribute('data-audio-state', 'error')
        setting_control(page, '#ambient-enabled').uncheck()
        save_settings(page)
        for sound in ['rain', 'wind', 'stream']:
            data = page.evaluate('''async sound=>{
                const r=await fetch('/ambience/'+sound+'.wav'),b=new Uint8Array(await r.arrayBuffer());
                return {ok:r.ok,size:b.length,header:String.fromCharCode(...b.slice(0,4))};
            }''', sound)
            assert data == {'ok': True, 'size': AMBIENCE[sound]['wavBytes'], 'header': 'RIFF'}, data
        print(f'SKIP {engine}: real audio unavailable (no AudioContext); PASS error fallback keeps reading, all three WAV resources accessible', flush=True)
        return False
    wait_audio(page, True)
    page.get_by_role('button', name='停止', exact=True).click()
    for sound, name in [('rain', '柔雨'), ('wind', '微风'), ('stream', '流水')]:
        page.get_by_role('button', name='阅读设置', exact=True).click()
        setting_control(page, name=name).click()
        # 草稿不立即配置阅读音频；保存后才检查新录音。
        save_settings(page)
        page.get_by_role('button', name='阅读设置', exact=True).click()
        expect(setting_control(page, '.ambient-status')).to_have_attribute('data-audio-state', 'playing', timeout=15000)
        wait_audio(page, True)
        wait_audio_fade(page)
        data = page.evaluate('''()=>{
            const c=window.__audioContexts.at(-1), s=c.probeSources.filter(s=>s.started&&!s.ended).at(-1).source;
            const rms=Array.from({length:s.buffer.numberOfChannels},(_,channel)=>{
                const a=s.buffer.getChannelData(channel);let energy=0;for(let i=0;i<a.length;i++)energy+=a[i]*a[i];return Math.sqrt(energy/a.length);
            });
            return {duration:s.buffer.duration,loop:s.loop,channels:s.buffer.numberOfChannels,rms,gain:c.probeGains.at(-1).gain.value};
        }''')
        assert abs(data['duration'] - AMBIENCE[sound]['duration']) < 0.01 and data['loop'] and data['channels'] == 2, data
        assert all(abs(actual - expected) < 0.002 for actual, expected in zip(data['rms'], AMBIENCE[sound]['rms'])), (sound, data)
        assert abs(data['gain'] - 0.2) < 0.01, (engine, sound, data)
        save_settings(page)
    if loop_check:
        start = page.evaluate('window.__audioContexts.at(-1).currentTime')
        sources = page.evaluate('window.__audioContexts.at(-1).probeSources.length')
        page.wait_for_function('args=>window.__audioContexts.at(-1).currentTime-args.start>=args.duration+0.1', arg={'start': start, 'duration': data['duration']}, timeout=int((data['duration'] + 15) * 1000))
        assert page.evaluate('window.__audioContexts.at(-1).probeSources.length') == sources
        wait_audio(page, True)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#ambient-volume').fill('37')
    assert abs(page.evaluate('window.__audioContexts.at(-1).probeGains.at(-1).gain.value') - 0.2) < 0.01
    save_settings(page)
    wait_audio_fade(page)
    assert abs(page.evaluate('window.__audioContexts.at(-1).probeGains.at(-1).gain.value') - 0.37) < 0.01
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#ambient-volume').fill('0')
    save_settings(page)
    wait_audio(page, False)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#ambient-volume').fill('20')
    save_settings(page)
    wait_audio(page, True)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#ambient-continue').uncheck()
    save_settings(page)
    wait_audio(page, False)
    assert active_count(page) == 0
    page.get_by_role('button', name='开始', exact=True).click()
    wait_audio(page, True)
    page.get_by_role('button', name='停止', exact=True).click()
    wait_audio(page, False)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#ambient-continue').check()
    assert active_count(page) == 0
    save_settings(page)
    wait_audio(page, True)
    page.evaluate('window.dispatchEvent(new Event("pagehide"))')
    wait_audio(page, False)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, name='柔雨').click()
    assert active_count(page) == 0
    save_settings(page)
    page.get_by_role('button', name='开始', exact=True).click()
    wait_audio(page, True)
    page.get_by_role('button', name='返回书架').click()
    wait_audio(page, False)
    page.get_by_role('button', name='继续阅读', exact=True).click()
    assert active_count(page) == 0
    page.get_by_role('button', name='阅读设置', exact=True).click()
    expect(setting_control(page, '#ambient-enabled')).to_be_checked()
    setting_control(page, '#ambient-enabled').uncheck()
    save_settings(page)
    print(f'PASS {engine}: real Web Audio decoding/loop/gain, three sounds, pause preference, silent entry, simulated pagehide and shelf cleanup', flush=True)


def fade_sample(page, duration=0):
    return page.evaluate('''duration=>new Promise(resolve=>{
        const frames=[];let start;
        const tick=time=>{
            start??=time;const d=document.querySelector('.reading-band').dataset;
            const rows=[...document.querySelectorAll('.reading-row')].map(row=>{
                const line=row.querySelector('.reading-trail');return {row:Number(row.dataset.row),opacity:Number(line.style.opacity),width:line.style.width,hidden:line.hidden};
            });
            frames.push({position:Number(d.position),row:Number(d.row),cols:Number(d.columns),rows});
            if(time-start>=duration)resolve(frames);else requestAnimationFrame(tick);
        };requestAnimationFrame(tick);
    })''', duration)


def assert_fade(page, engine):
    page.get_by_role('button', name='阅读设置', exact=True).click()
    # 渐隐层次采样依赖连续滚动与「视线停留行」；默认定页阅读下该控件禁用。
    setting_control(page, '#motion-paged').uncheck()
    setting_control(page, name='留痕·渐隐').click()
    expect(setting_control(page, name='留痕·渐隐')).to_have_attribute('aria-pressed', 'true')
    setting_control(page, name='隐藏标点').click()
    setting_control(page, '#font-size').fill('28')
    setting_control(page, '#max-lines').fill('10')
    setting_control(page, '#cursor-row').fill('8')
    setting_control(page, '#reading-speed').fill('600')
    for key, value in [('trailCurrent', '100'), ('trailRecent', '65'), ('trailMinimum', '25')]:
        expect(setting_control(page, '#'+key)).to_have_value(value)
    save_settings(page)
    open_page_drawer(page); page.get_by_label('跳转页码').fill('3')
    page.get_by_role('button', name='跳转', exact=True).click()
    page.get_by_role('button', name='开始', exact=True).click()
    frames = fade_sample(page, 3300)
    page.get_by_role('button', name='停止', exact=True).click()
    assert frames[-1]['row'] > frames[0]['row']
    def target(age):
        return 1 if age <= 0 else (65 - 40 * min(1, max(0, age-1) / 5)) / 100
    for frame in frames:
        elapsed = (frame['position'] - frame['row'] * frame['cols']) / 10
        t = min(1, max(0, elapsed) / 0.4)
        blend = t*t*(3-2*t)
        for row in frame['rows']:
            age = frame['row'] - row['row']
            expected = 1 if age <= 0 else target(age-1) + (target(age)-target(age-1))*blend
            assert abs(row['opacity']-expected) < 0.001, (frame, row, expected)
    snapshot = fade_sample(page)[0]
    page.wait_for_timeout(600)
    assert fade_sample(page)[0] == snapshot
    page.screenshot(path=str(ARTIFACTS / f'{engine}-fade-reading.png'))
    page.get_by_role('button', name='返回书架').click()
    page.reload()
    page.get_by_role('button', name='继续阅读', exact=True).click()
    assert fade_sample(page)[0] == snapshot
    before = position(page)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#trailCurrent').fill('50')
    expect(setting_control(page, '#trailRecent')).to_have_value('50')
    expect(setting_control(page, '#trailMinimum')).to_have_attribute('max', '50')
    setting_control(page, '#trailRecent').fill('35')
    setting_control(page, '#trailMinimum').fill('0')
    setting_control(page, '#trail-fade-lines').fill('1')
    setting_control(page, '#trail-fade-duration').fill('0')
    page.screenshot(path=str(ARTIFACTS / f'{engine}-fade-settings.png'))
    save_settings(page)
    assert position(page) == before
    sample=fade_sample(page)[0]
    for row in sample['rows']:
        age=sample['row']-row['row']
        assert row['opacity'] == (0.5 if age <= 0 else 0.35 if age == 1 else 0)
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, name='留痕').click()
    save_settings(page)
    assert all(row['opacity'] == 1 for row in fade_sample(page)[0]['rows'])
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#guide-visible').uncheck()
    save_settings(page)
    assert all(row['opacity'] == 0 for row in fade_sample(page)[0]['rows'])
    page.get_by_role('button', name='阅读设置', exact=True).click()
    setting_control(page, '#guide-visible').check()
    setting_control(page, name='留痕·渐隐').click()
    setting_control(page, name='恢复渐隐默认').click()
    setting_control(page, name='跟随').click()
    expect(page.locator('#trail-fade-lines')).to_have_count(0)
    expect(page.locator('#trailRecent')).to_have_count(0)
    save_settings(page)
    expect(page.locator('.reading-trail:not([hidden])')).to_have_count(0)
    assert_reader_layout(page)
    print(f'PASS {engine}: opacity gradients/transitions, pause/reload equality, constrained sliders, zero floor, transparent override, pointer unaffected', flush=True)


def assert_audio_errors(browser, device, url):
    context = browser.new_context(**device, service_workers='block')
    install_audio_probe(context)
    mode = {'value': 'missing'}
    errors = []
    def audio_route(route):
        if mode['value'] == 'missing':
            route.fulfill(status=404, body='missing')
        elif mode['value'] == 'invalid':
            route.fulfill(body=b'not a WAV' * 20)
        elif mode['value'] == 'decode':
            bad = bytearray(100)
            bad[:4] = b'RIFF'; bad[4:8] = (92).to_bytes(4, 'little'); bad[8:12] = b'WAVE'
            route.fulfill(body=bytes(bad), content_type='audio/wav')
        else:
            route.continue_()
    context.route('**/ambience/rain.wav', audio_route)
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(url); page.wait_for_load_state('networkidle')
        upload(page, '音频恢复.txt', ('甲乙丙丁' * 1000).encode()); close_import(page)
        page.get_by_role('button', name='阅读《音频恢复》', exact=True).click()
        page.get_by_role('button', name='阅读设置', exact=True).click()
        setting_control(page, '#ambient-enabled').check(); setting_control(page, '#ambient-volume').fill('60')
        for failure, message, code in [('missing', '音频资源响应异常', 'E03'), ('invalid', '本地音频数据不完整', 'E04'), ('decode', '音频解码失败', 'E05')]:
            mode['value'] = failure
            save_settings(page)
            before = position(page)
            page.get_by_role('button', name='开始', exact=True).click()
            page.wait_for_function('before=>Number(document.querySelector(".reading-band").dataset.position)>before', arg=before)
            page.get_by_role('button', name='阅读设置', exact=True).click()
            expect(setting_control(page, '.ambient-status')).to_have_attribute('data-audio-state', 'error')
            expect(setting_control(page, '.ambient-status')).to_contain_text(message)
            expect(setting_control(page, '.ambient-status')).to_contain_text('错误码 ' + code)
            expect(page.get_by_role('button', name='重试环境音')).to_be_visible()
            assert active_count(page) == 0
        page.screenshot(path=str(ARTIFACTS / 'audio-error-detail.png'))
        mode['value'] = 'normal'
        save_settings(page)
        page.get_by_role('button', name='开始', exact=True).click()
        wait_audio(page, True); wait_audio_fade(page)
        assert abs(page.evaluate('window.__audioContexts.at(-1).probeGains.at(-1).gain.value') - 0.6) < 0.01
        page.get_by_role('button', name='阅读设置', exact=True).click()
        expect(setting_control(page, '.ambient-status')).to_have_text('环境音播放中')
        assert not errors, errors
        print('PASS chromium: HTTP/data/decode errors show distinct codes, reading continues, retry restores real playback at 60%', flush=True)
    finally:
        context.close()


def main():
    url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:4173'
    results=[]
    with sync_playwright() as p:
        for engine in [p.chromium,p.webkit]:
            browser=engine.launch(headless=True)
            context=browser.new_context(**p.devices['iPhone 13'])
            install_audio_probe(context)
            page=context.new_page(); errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            try:
                page.goto(url);page.wait_for_load_state('networkidle')
                upload(page,'声音与层次.txt',('甲乙丙丁戊己庚辛壬癸'*3000).encode())
                close_import(page)
                page.get_by_role('button',name='阅读《声音与层次》',exact=True).click()
                assert_ambience(page,engine.name,loop_check=True)
                assert_fade(page,engine.name)
                if engine.name == 'chromium':
                    page.evaluate('async()=>{await navigator.serviceWorker.ready;}')
                    page.get_by_role('button',name='返回书架').click()
                    page.reload()
                    page.wait_for_function('navigator.serviceWorker.controller!==null')
                    context.set_offline(True)
                    page.reload()
                    page.get_by_role('button',name='继续阅读',exact=True).click()
                    assert_ambience(page,'chromium PWA offline')
                    context.set_offline(False)
                    assert_audio_errors(browser, p.devices['iPhone 13'], url)
                assert not errors,errors
                results.append({'browser': engine.name, 'fade': 'passed', 'audio': 'passed' if page.evaluate('typeof window.AudioContext==="function"') else 'skipped: no AudioContext; fallback passed'})
            except Exception:
                page.screenshot(path=str(ARTIFACTS/f'{engine.name}-comfort-failure.png'))
                raise
            finally:
                context.close();browser.close()
    print(json.dumps({'results':results}),flush=True)
    return results


if __name__=='__main__':
    try:
        results = main()
    except Exception as error:
        (ARTIFACTS/'comfort-result.json').write_text(json.dumps({'status':'failed','error':str(error)},ensure_ascii=False),encoding='utf-8')
        raise
    else:
        (ARTIFACTS/'comfort-result.json').write_text(json.dumps({'status':'completed','results':results}),encoding='utf-8')
