---
创建日期: <% tp.file.creation_date() %>
最后编辑时间: <% tp.file.last_modified_date() %>
标签: "[[+每日笔记]]"
---

<%*
// === 🗓️ 自动检查并创建月度笔记 ===
const year = tp.date.now("YYYY");
const month = tp.date.now("MM");
const monthCN = moment().format("MMMM");
const folderPath = `Work/Diary/${year}/${month}-${monthCN}`; // ← 与核心日记 format 同一月份目录
const fileName = `${year}-${month}`;                   // ← 2026-08
const templateName = "Month Note Template";            // ← 模板名不变

// ✅ 自动创建目标文件夹（已存在则静默跳过）
await app.vault.createFolder(folderPath).catch(() => {});

// ✅ 安全获取模板
const templateFile = tp.file.find_tfile(templateName);
if (!templateFile) {
    new Notice(`❌ 找不到模板「${templateName}」，请检查 Templater 设置`);
    return;
}

const fullPath = `${folderPath}/${fileName}.md`;
const exists = app.vault.getAbstractFileByPath(fullPath);

if (!exists) {
    await tp.file.create_new(templateFile, fileName, false, folderPath);
    new Notice(`📅 本月笔记已生成：${fullPath}`);
}
// === ✅ 月度检查结束 ===
%>
```dataviewjs
/*
    previous/next note by date for Daily Notes
    Also works for other files having a `date:` YAML entry.
    MCH 2021-06-14
*/
var none = '(none)';
var p = dv.pages('"' + dv.current().file.folder + '"').where(p => p.file.day).map(p => [p.file.name, p.file.day.toISODate()]).sort(p => p[1]);
var t = dv.current().file.day ? dv.current().file.day.toISODate() : luxon.DateTime.now().toISODate();
// Obsidian uses moment.js; Luxon’s format strings differ!
var format = app['internalPlugins']['plugins']['daily-notes']['instance']['options']['format'] || 'YYYY-MM-DD';
var current = '(' + moment(t).format(format) + ')';
var nav = [];
var today = p.find(p => p[1] == t);
var next = p.find(p => p[1] > t);
var prev = undefined;
p.forEach(function (p, i) {
    if (p[1] < t) {
        prev = p;
    }
});
nav.push(prev ? '[[' + prev[0] + ']]' : '暂无');
//nav.push(today ? today[0] : '暂无');
nav.push(today ? today[0] : current);
nav.push(next ? '[[' + next[0] + ']]' : '暂无');

//dv.list(nav);
//dv.paragraph(nav.join(" · "));
dv.paragraph(nav[0] + ' ← ' + nav[1] + ' → ' + nav[2]);
```


---
### 📅 Daily Questions
##### 🌜 昨晚下班后，我...
- 

##### 🙌 我现在兴奋的一件事是......
- 

##### 🚀 今天计划完成的几件事是......
- 

##### 👎 今天我正在努力解决的几件事是......
- 

---
### 🖥 Work Management
##### 🔖 昨日遗留的短期任务：
- 

##### 🧸 今天的任务记录：



---
# 📝 Notes
<% tp.file.cursor() %>

---
### Notes created today
```dataviewjs
let today = dv.current().file.day ? dv.current().file.day.toISODate() : luxon.DateTime.now().toISODate();
dv.list(dv.pages().where(p => p.file.cday && p.file.cday.toISODate() == today).sort(p => p.file.ctime).map(p => p.file.link));
```

### Notes last touched today
```dataviewjs
let today = dv.current().file.day ? dv.current().file.day.toISODate() : luxon.DateTime.now().toISODate();
dv.list(dv.pages().where(p => p.file.mday && p.file.mday.toISODate() == today).sort(p => p.file.mtime).map(p => p.file.link));
```
