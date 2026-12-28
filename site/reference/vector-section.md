## 向量分析

想知道「哪些改进在不同项目里反复出现」，可以直接使用已有索引。先检查当前对话有哪些工具，无需安装知识挖掘 Skill。

1. **看分布。** 用 `vector_overview` 看主要领域和覆盖缺口，用 `vector_evolution` 比较变化。修改时间只能说明笔记更新过。
2. **找联系。** 用 `vector_cluster` 选代表笔记，`vector_relations` 找跨主题线索，`vector_neighbors` 查找相近或相反的记录。内容相似也可能源于同一份模板。
3. **回查原文。** 用 `read_evidence` 核对实际做法，区分「计划改进」和「已经采用」。需要 HTML 报告时，调用 `render_report`，用本轮返回的 `[e1]` 等编号引用证据。

原始向量留在本地。统计会进入当前聊天模型的上下文，获准后才读取关键词和原文片段。[查看向量工具参数和调用示例（JSON）](https://golddream-y.github.io/obsidian-ratel/api/vector/tools.json)
