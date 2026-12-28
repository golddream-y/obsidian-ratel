/**
 * @file src/ui/knowledge/atlas-styles.ts
 * @description 自包含报告的日间、夜间、窄屏和打印样式，限定在独立文档内
 * @module ui/knowledge/atlas-styles
 */
export const atlasStyles=`
:root{
 --bg:#f8f7f2;--panel:#fffefa;--tint:#f3f1e9;--ink:#232520;--body:#41463f;--muted:#686e65;--accent:#b8441b;--orange:#e7612b;--line:#dfded5;--subline:#ebe9e1;--edge:#706e65;--paperdot:#e9e7dd;
 --mono:"SFMono-Regular",Consolas,"Liberation Mono",monospace;--head:"Songti SC","STSong","Source Han Serif SC","Noto Serif CJK SC",serif;--ui:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;
 --reader:min(90%,1264px);--round:14px;--gutter:clamp(20px,2.45vw,38px)
}
*{box-sizing:border-box}body,h1,h2,h3,p,figure,blockquote{margin:0}
html{scroll-padding-top:18px;scroll-behavior:smooth}
body{font:16px/1.65 var(--ui);font-variant-numeric:tabular-nums;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
.wrap{width:var(--reader);margin:auto}a{color:inherit;text-decoration:none}a:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
a:hover{color:var(--accent)}a svg{vertical-align:middle}b,strong,h3{font-weight:650}
.skip{position:fixed;z-index:5;left:1rem;top:-8rem;background:var(--panel);padding:10px}.skip:focus{top:1rem}
header{border-bottom:1px solid var(--line)}.mast,nav,.edition,.brand,.numbers,.intro,.ptitle,.caption,.chapter,.plothead,.key,footer>.wrap,.qhead,.proof,.evi{display:flex;align-items:center}
.mast{min-height:74px;justify-content:space-between;gap:20px}.brand{gap:10px}.brand svg{height:32px;width:32px}
.brand b{font:750 23px/1 Avenir,"Helvetica Neue",Arial,sans-serif;letter-spacing:-.9px}.brand>span{padding-left:15px;border-left:1px solid var(--line);margin-left:5px;font-size:15px;font-weight:550;line-height:1.2}
nav{gap:clamp(18px,2.5vw,38px);font-size:14px;color:var(--body)}nav a{padding:8px 0}nav a:hover{box-shadow:inset 0 -2px var(--orange)}
.edition{gap:16px;color:var(--muted)}.edition time{font:13px var(--mono)}
.intro{padding:39px 0 29px;justify-content:space-between;align-items:flex-end;gap:38px}
.title{max-width:725px}.title h1{font:800 clamp(36px,3.5vw,48px)/1.2 var(--head);letter-spacing:-.035em}
.title h1 span{color:var(--orange);font-weight:900}
.title p{max-width:45em;margin-top:12px;font-size:clamp(15px,1.22vw,17px);line-height:1.78;color:var(--body);text-wrap:pretty}
.title strong,.inline{color:var(--accent)}.inline{font-weight:bold;white-space:nowrap;padding-left:4px}
.numbers{flex:none;margin-bottom:4px}.numbers div{padding-inline:clamp(18px,2.18vw,36px);border-left:1px solid var(--line)}.numbers div:first-child{padding-left:0;border:0}.numbers div:last-child{padding-right:0}
.numbers b{font:500 clamp(34px,3.1vw,46px)/1.1 Georgia,"Times New Roman",serif;letter-spacing:-.035em}
.numbers small{display:block;font-size:13px;color:var(--muted);margin-top:6px}
.stage{position:relative;scroll-margin-top:12px}.route{position:absolute;inset:0 auto auto 0;width:1px;height:1px;pointer-events:none;scroll-margin-top:18px}
.board{background:var(--panel);border:1px solid var(--line);border-radius:var(--round);overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr) clamp(314px,27vw,374px);box-shadow:0 3px 8px #38280304}
.plot{display:flex;flex-direction:column;justify-content:space-between;min-width:0;background-image:radial-gradient(circle,var(--paperdot) .8px,transparent 1px);background-size:18px 18px;background-position:9px 9px}
.plothead,.key{padding-inline:26px;justify-content:space-between;gap:10px}.plothead{margin:21px 0 0}
.plothead b,.plothead .reset,.key span,.accent,.back,.cross a,.tags,.refs,.dname{display:inline-flex;gap:8px;align-items:center}
.plothead b{font-size:17px}.plothead b svg{color:var(--accent)}.hint,.key,.caption,.scale,.back,.ptitle small,.reset,.detail h3 small,.up,footer{font-size:13px;color:var(--muted)}
.hint,.plothead b,.key span,.key a{background:var(--panel)}
.plothead .reset{display:none;color:var(--accent)}.back svg,.reset svg{transform:rotate(180deg)}
.atlas{display:block;width:100%;height:auto;overflow:hidden;margin:auto 0}.atlas.thin{display:none}.atlas text{pointer-events:none}
.planet,.wire{cursor:pointer;outline:none}.planet,.nebula,.wire,.halo{transition:opacity .18s ease}.halo{opacity:0}.planet:hover .halo,.planet:focus-visible .halo{opacity:1}.planet:hover,.wire:hover,.planet:focus,.wire:focus{opacity:1!important}.planet:focus-visible .halo{stroke:var(--ink);stroke-width:3}.wire:hover rect,.wire:focus-visible rect{stroke:var(--accent);stroke-width:1.8}.wire:hover .thread,.wire:focus-visible .thread{stroke:var(--accent)}
.key{justify-content:flex-start;flex-wrap:wrap;gap:10px 23px;margin:2px 0 19px;font-size:12px}
.key a{margin-left:auto}.key i{display:inline-block;width:25px;border-top:1.8px solid currentColor}
.key i.dashed{border-top-style:dashed}.key i.solid{position:relative}.key i.solid:after{content:"";position:absolute;right:0;top:-4px;width:6px;height:6px;transform:rotate(45deg);border-top:1.6px solid;border-right:1.6px solid}
.key i.little,.dot{display:inline-block;flex:none;width:7px;height:7px;background:var(--hue,var(--muted));border:0;border-radius:100%}
.panel{border-left:1px solid var(--line);min-width:0;padding:25px clamp(21px,2.1vw,31px);display:flex;align-items:stretch}.panel>*{width:100%}.overview{display:flex;flex-direction:column;justify-content:space-between}.ptitle,.row{justify-content:space-between}
.ptitle h3,.detail h3{font-size:19px}.ptitle small{font-size:12px}
.rows{margin:13px 0 12px}.row{display:grid;grid-template-columns:1fr auto 55px;align-items:center;gap:5px 6px;padding:9px 0;font-size:14px}
.dname{font-weight:550;gap:10px}.dot{width:9px;height:9px}.row b,.row .share{font:600 14px var(--mono);text-align:right}
.row b small,.share{color:var(--muted)}.row b small{font:12px var(--ui)}.row .share{font-weight:400;font-size:13px}
.track{display:block;grid-column:1/-1;height:5px;background:var(--tint);border-radius:4px;overflow:hidden}
.track i{display:block;background:var(--hue);height:100%;border-radius:4px}.row:hover .dname{text-decoration:underline;text-underline-offset:4px}.scale{font-size:11px;line-height:1.65;margin-top:8px}.brief{color:var(--body);font-size:14px;line-height:1.75;border-top:1px solid var(--line);padding-top:14px}
.brief b{color:var(--accent)}.detail{display:none}.detail h3{margin:17px 0 10px;line-height:1.5}.detail .dot{margin-right:10px;vertical-align:3px}.detail h3 small{float:right;font-weight:400;margin-top:5px}
.detail p{font-size:14px;color:var(--body);line-height:1.8}.detail .noteText{margin:14px 0 15px;border-left:2px solid var(--line);padding-left:12px;color:var(--muted)}
.ptags{margin:21px 0 -10px;font-size:13px;color:var(--accent);font-weight:600}
.tags{flex-wrap:wrap;gap:6px;margin-top:13px}.tags span{font-size:12px;background:var(--tint);color:var(--body);padding:3px 8px;border-radius:5px}
.accent,.cross a{color:var(--accent);font-size:14px;line-height:1.5;font-weight:560}.accent:hover,.cross a:hover{text-decoration:underline;text-underline-offset:4px}
.cross{margin-top:18px}.cross a{display:flex;border-top:1px solid var(--subline);padding:10px 0;justify-content:space-between}
.caption{justify-content:space-between;line-height:1.8;padding:13px 2px 0;font-size:12px;gap:10px}
.chapter{border-top:1px solid var(--line);justify-content:space-between;margin-top:50px;padding:29px 0 24px}
.chapter h2,.method h2{font:750 29px/1.38 var(--head)}.chapter h2 span{font:italic 27px Georgia;color:var(--accent);margin-right:6px}
.twocol,.compare,.quotes,.methods{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 clamp(25px,5vw,75px)}
.feature{position:relative}.feature:first-child:after{content:"";width:1px;height:100%;background:var(--line);display:block;position:absolute;right:clamp(-37.5px,-2.5vw,-12px);top:0}
.feature h3,.insight h3{font-size:clamp(18px,1.53vw,22px);line-height:1.5;letter-spacing:-.01em}
.feature p,.insight p,.sourceintro,.method p{margin-top:10px;font-size:15px;color:var(--body);line-height:1.88}
.feature .explain{font-size:13px;color:var(--muted);line-height:1.75;margin-top:16px}.refs{gap:5px;vertical-align:2px;margin-inline-start:3px}.refs a{font:12px/1 var(--mono);padding:4px 5px;border:1px solid var(--line);border-radius:4px;color:var(--accent);background:var(--panel)}
.refs a:hover{color:var(--panel);background:var(--accent);border-color:var(--accent)}
.timeline,.matrix{margin-top:18px}.mr,.time-row,.months{min-height:42px;display:grid;grid-template-columns:1fr .8fr 2fr;gap:3px;align-items:center;text-align:center;font:14px var(--mono);border-bottom:1px solid var(--line)}
.mr{min-height:49px}.mr b,.mr:first-child,.time-row b,.months{font:550 14px var(--ui)}
.mr>*:first-child,.months>*:first-child,.time-row b{text-align:left}.mr.mh,.months{font:13px var(--ui);color:var(--muted);min-height:35px}
.mr:not(.mh):hover,.time-row:hover,.quote:target,.insight:target{background:var(--panel)}
.time-row,.months{grid-template-columns:1fr 1.55fr 1.55fr .95fr;gap:6px}.time-row span{display:grid;gap:3px;text-align:left;line-height:1.4}.time-row i{display:inline-block;height:6px;background:var(--hue);border-radius:0 2px 2px 0}.time-row span:first-of-type i{opacity:.48}
.time-row em{text-align:right;font-style:normal}.months{text-align:left}.months span:last-child{text-align:right}
.insight{display:grid;grid-template-columns:24% 1fr;gap:18px;padding:34px var(--gutter);border-bottom:1px solid var(--line);scroll-margin-top:6px}
.insight:target,.quote:target{box-shadow:inset 3px 0 var(--orange)}.relid{font:italic 28px Georgia;color:var(--accent)}.relid span{display:block;font:600 14px/1.5 var(--ui);color:var(--body);margin-top:8px}
.take b{color:var(--accent);margin-right:8px}.proof,.evi{font-size:13px;gap:8px;color:var(--muted);flex-wrap:wrap;margin-top:16px}.evi{margin:6px 0 18px}
.compare{gap:1px;background:var(--line);border:1px solid var(--line);border-radius:9px;overflow:hidden;margin:22px 0}
.compare>div{padding:18px;background:var(--panel)}.compare small{display:block;color:var(--muted);font-size:13px}.compare b{font:600 15px var(--ui);color:var(--accent)}.compare p{font-size:14px}
.sourceintro{margin:0 0 20px}.quotes{gap:0 30px}.quote{padding:20px 15px;border-top:1px solid var(--line)}
.qhead{gap:10px}.qno{font:14px var(--mono);color:var(--accent)}.loc{font-size:13px;color:var(--muted)}blockquote{padding:12px 0 10px;font:16px/1.8 var(--head);color:var(--body)}
.return{display:flex;gap:12px;font-size:12px;color:var(--muted)}.method{margin-top:40px;padding:var(--gutter);background:var(--tint);border-radius:var(--round)}
.method h2{font-size:23px}.methods{grid-template-columns:repeat(3,1fr);gap:36px;margin-top:17px}.methods h3{font-size:15px}.methods p{font-size:14px;margin-top:4px}
footer>.wrap{gap:18px;justify-content:space-between;padding:25px 0 40px}footer b{font-size:17px;color:var(--ink)}footer span{margin-right:auto}
.mr:target{background:var(--tint);box-shadow:inset 3px 0 var(--orange);padding-left:9px;scroll-margin-top:48px}
.term-links{display:flex;flex-wrap:wrap;gap:6px 15px;margin-top:17px;font-size:12px;line-height:1.75}
.term-links b{width:100%;color:var(--muted);font-weight:500}.term-links a,.proof>a{color:var(--accent)}
.term-links a:hover,.proof>a:hover{text-decoration:underline;text-underline-offset:4px}.proof>a{margin-right:7px}
@media(prefers-color-scheme:dark){
:root{--bg:#201f1c;--panel:#292823;--tint:#35342f;--ink:#f4f0e6;--muted:#b9b4aa;--line:#4d4b42;--subline:#424137;--body:#dcd8ce;--accent:#ff9869;--edge:#d0c9b8;--paperdot:#3a3932}
.nebula,.track i,.dot,.time-row i{filter:brightness(1.3)}
}
@media(max-width:1070px){
:root{--reader:93%}.mast{height:68px}.plothead,.key{padding-inline:18px}
.intro{gap:24px;padding:28px 0 23px}.numbers div{padding-inline:15px}
.panel{padding:20px}.board{grid-template-columns:minmax(0,1fr) 295px}.row{padding-block:7px}
.key{gap:8px 12px}.plothead{margin-top:17px}.key a{display:none}
}
@media(max-width:930px){
.board{grid-template-columns:1fr}.atlas.wide{max-width:850px;margin-inline:auto}
.panel{border-left:none;border-top:1px solid var(--line);padding:18px 24px}.brief,.scale{display:none}.rows{display:grid;grid-template-columns:1fr 1fr;gap:2px 38px;margin:12px 0 0}.row{padding-block:6px}
.intro{align-items:flex-start;flex-direction:column;gap:15px}.numbers b{font-size:30px}.numbers div{padding-inline:26px}
.numbers small{margin-top:2px}.title p{max-width:none}
.edition time{display:none}.mast{gap:12px}nav{gap:17px}.twocol{grid-template-columns:1fr;gap:34px}.feature:first-child:after{display:none}.methods{gap:20px}
}
@media(max-width:710px){
:root{--reader:92%}.mast{height:auto;padding:15px 0 9px;flex-wrap:wrap;gap:4px}.edition{order:1}.edition time{display:block;font-size:11px}
.brand{gap:8px}.brand b{font-size:21px}.brand svg{width:27px;height:27px}.brand>span{font-size:13px;padding-left:10px;margin-left:1px}
nav{width:100%;justify-content:space-between;order:2;gap:5px;margin-top:5px}nav a{font-size:13px;padding:6px 0}
.title h1{font-size:32px}.title p{font-size:14px;margin-top:8px;line-height:1.68}
.numbers{width:100%;justify-content:space-between;margin:0}.numbers div{padding:0;border:0}.numbers b{font-size:28px}.numbers small{font-size:12px;margin-top:1px}
.intro{gap:14px;padding:22px 0 19px}.plothead{padding:0 15px;margin:14px 0 4px}.plothead b,.ptitle h3{font-size:16px}.hint,.plothead .reset{font-size:12px}
.key{margin:4px 0 13px;font-size:11px;gap:7px 14px;padding:0 12px;justify-content:center}.key i{width:17px}.key span{gap:5px}
.panel{padding:17px}.rows{gap:4px 22px}.row .share{display:none}.row{grid-template-columns:1fr auto;column-gap:2px;font-size:13px}.row b{font-size:12px}.dname{gap:6px}
.chapter{padding:20px 0 16px;margin-top:31px}.chapter h2{font-size:24px}.chapter h2 span{font-size:21px}
.insight,.quotes,.compare,.methods{grid-template-columns:1fr}.insight{padding:22px 10px;gap:10px}
.relid span{display:inline;margin-left:10px}.relid{font-size:22px}
.feature p,.insight p,.sourceintro{font-size:14px}.mr,.mr b,.months,.time-row,.time-row b{font-size:12px}.mr.mh{font-size:11px}
footer>.wrap{gap:12px;flex-wrap:wrap;font-size:12px}footer span{order:3;width:100%}.qhead{gap:8px}.qhead b{font-size:14px}.loc{font-size:12px}
}
@media(max-width:570px){.atlas.wide{display:none}.atlas.thin{display:block;max-width:400px;margin:auto}.plothead b svg{width:17px}.hint{font-size:11px}}
@media(max-width:375px){.edition time,.hint{display:none}.rows{grid-template-columns:1fr}.row .share{display:block}.row{grid-template-columns:1fr auto 60px}.key{gap:6px 8px}.key span{font-size:10px}.mr.mh{font-size:10px}.mr b{font-size:11px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important}}
@media print{
:root{--reader:100%;--bg:white;--panel:white;--ink:black;--body:#333;--muted:#555;--line:#ddd;--tint:#eee;--edge:#555;--paperdot:transparent;--accent:#9b391d}
body{print-color-adjust:exact;-webkit-print-color-adjust:exact}
nav,.up,.hint,.reset,.detail,.caption a,.return,.key a,.proof>a{display:none!important}.overview{display:flex!important}.atlas.wide{display:block}.atlas.thin{display:none}
.article,.insight,.quote,.method{break-inside:avoid}.chapter{break-after:avoid}
.nebula,.planet,.wire{opacity:1!important}.halo{opacity:0!important}
}


body{overflow-wrap:anywhere}
blockquote{white-space:pre-wrap}
:lang(zh-CN) h1 span{font-size:0}:lang(zh-CN) h1 span:before{content:"。";font-size:2.5rem}
.panel,.sky,.rows,.matrix{max-height:36rem;overflow:auto}
.sky,.rows,.matrix{scrollbar-width:thin}
.sky{max-height:32rem}.rows{max-height:25rem}
.stage .detail{overflow:auto}
.route:target ~ .board :is(.overview,.hint){display:none}
.route:target ~ .board .reset{display:inline-flex}
.route:target ~ .board .nebula{opacity:.18}
.route:target ~ .board :is(.planet,.wire){opacity:.55}
.refs,.term-list,.return,.qhead{flex-wrap:wrap}
.term-list{display:flex;align-items:center;gap:.25rem .75rem;font:13px/1.6 var(--ui)}
.mr{padding-block:.5rem}.mr>span:last-child{text-align:left}
.time-row,.months{padding-block:7px}.time-row span{font-size:13px}
.method details{border-top:1px solid var(--line);padding-top:14px;margin-top:18px}
summary{cursor:pointer;font-size:14px}
.relid small,.insight small{font:13px/1.6 var(--ui);color:var(--muted)}
.relid small{display:block;margin-top:.4rem}
.key i.adjacent{width:12px;height:12px;border:1px solid currentColor;border-radius:100%}
.key a[href="#relations"]{display:inline;color:var(--accent)}
.up,.caption a,.share{flex:none}
.numbers,.ptitle,.key,.plothead{flex-wrap:wrap}
@media(max-width:930px){
.route:target ~ .board .panel{grid-row:1;border-bottom:1px solid var(--line)}
.panel{max-height:25rem}.sky{max-height:26rem}.rows{max-height:18rem}
}
@media(max-width:710px){
.numbers{gap:10px}.numbers div:first-child,.numbers div{padding:0}.caption{flex-wrap:wrap}.rows{grid-template-columns:1fr}
.row{grid-template-columns:minmax(0,1fr) auto 60px}.row .share{display:block}
.time-row span{font-size:12px}.chapter h2{font-size:21px}.time-row,.months{grid-template-columns:1fr 1.5fr 1.5fr .8fr}
}
@media print{
.panel,.sky,.rows,.matrix{max-height:none;overflow:visible}.board,.feature{break-inside:auto}
}

`;
