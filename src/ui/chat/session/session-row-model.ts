/**
 * @file src/ui/chat/session/session-row-model.ts
 * @description 会话下拉菜单行模型：进行中/历史分段与行徽（纯函数，无 Svelte 依赖）
 * @module ui/chat/session/session-row-model
 */

/** 行运行态；与 registry 的 SessionRunStatus 对齐（UI 层复刻，避免 UI 消费 core 可变引用）。 */
export type RowRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

/** 菜单行输入：会话 id + 运行态 + 排队数。 */
export interface SessionRowInput {
	id: string;
	status: RowRunStatus;
	queueCount: number;
}

/** 行徽：只渲染存活态（running/waiting），终态无徽。 */
export interface SessionRowBadge {
	kind: 'running' | 'waiting';
	queueCount: number;
}

/** 带分段与行徽的行视图。 */
export interface SessionRowView extends SessionRowInput {
	active: boolean;
	badge: SessionRowBadge | null;
}

/**
 * 行排序：进行中（running/waiting/有排队）在前，其余保持原序（稳定排序）。
 * 关键路径:终态（done/failed/stopped）与 idle 一律无徽，只按 active 分段。
 */
export function sortSessionRows(rows: SessionRowInput[]): SessionRowView[] {
	const mapped: SessionRowView[] = rows.map((r) => {
		const active = r.status === 'running' || r.status === 'waiting' || r.queueCount > 0;
		const badge: SessionRowBadge | null =
			r.status === 'running' || r.status === 'waiting'
				? { kind: r.status, queueCount: r.queueCount }
				: null;
		return { ...r, active, badge };
	});
	return mapped.sort((a, b) => Number(b.active) - Number(a.active));
}
