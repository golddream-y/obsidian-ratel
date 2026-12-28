---
创建日期: <% tp.file.creation_date() %>
最后编辑时间: <% tp.file.last_modified_date() %>
标签: ""
---

```dataviewjs
var p = dv.pages('"Work/Diary"').where(p => p.file.name.match(/^\d{4}-\d{2}$/)).sort(p => p.file.name);
var cur = dv.current().file.name;
var idx = p.findIndex(p => p.file.name === cur);
var prev = idx > 0 ? '[[' + p[idx-1].file.name + ']]' : '暂无';
var next = idx < p.length - 1 ? '[[' + p[idx+1].file.name + ']]' : '暂无';
dv.paragraph(prev + ' ← (' + cur + ') → ' + next);
```

---

### 🎯 本月目标

整体目标：

> 优先级：🔴 必须完成　🟡 尽量完成　🟢 有余力再做　⚪ 备选/观望
> 状态：⏳ 进行中　✅ 完成　❌ 取消　➡️ 流转（备注写去向）

| #   | 优先级 | 目标  | 状态  | 备注  |
| --- | --- | --- | --- | --- |
| 1   | 🔴  |     | 🔲  |     |
| 2   | 🟡  |     | 🔲  |     |
| 3   | 🟢  |     | 🔲  |     |
| 4   | ⚪   |     | 🔲  |     |

---

### 📋 任务记录

> 结果可选：✅ 完成　❌ 取消　🔲 未开始　⏳ 进行中　➡️ 流转到下月（备注写去向）

| 日期  | 任务  | 关联目标# | 结果  | 备注  |
| --- | --- | ----- | --- | --- |
|     |     |       |     |     |
|     |     |       |     |     |
|     |     |       |     |     |
|     |     |       |     |     |
|     |     |       |     |     |

> 💡 「关联目标#」对应上方目标编号，方便月底复盘时追溯

---

### 💡 月末复盘

##### ✅ 做到了什么：

-

##### ❌ 没做到什么，为什么：

-

##### 🌱 下个月想调整什么：

-
