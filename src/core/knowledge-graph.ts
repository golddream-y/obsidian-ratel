/**
 * @file src/core/knowledge-graph.ts
 * @description 从本次人工核对记录生成实践覆盖、方向佐证和回查列表的共同快照
 * @module core/knowledge-graph
 * @depends core/knowledge-discoveries
 */
import type { KnowledgeItem } from './knowledge-discoveries';

export const PRACTICE_PHASES = ['proposed', 'decided', 'planned', 'done', 'reading'] as const;
export const PRACTICE_RELATIONS = ['single', 'before', 'participates', 'aims', 'measures',
	'analogy', 'contrast', 'depends_on', 'evolves_to', 'counterexample'] as const;

/** 由用户显式指定行动阶段、独立事件及其证据方向。端点必须来自原判断。 */
export interface PracticeReview {
	item: KnowledgeItem;
	event: string;
	scope: string;
	phase: typeof PRACTICE_PHASES[number];
	from: number;
	to: number;
	relation: typeof PRACTICE_RELATIONS[number];
	vote: 'support' | 'against' | 'missing';
}

interface GraphNode {
	name: string;
	events: string[];
	reviews: PracticeReview[];
}

interface GraphEdge {
	from: string;
	to: string;
	relation: PracticeReview['relation'];
	symmetric: boolean;
	reviews: PracticeReview[];
	support: string[];
	against: string[];
	missing: string[];
	conflict: string[];
}

function valid(row: PracticeReview): boolean {
	const endpoint = (index: number) => {
		const node = row.item.nodes[index];
		return node && row.item.paths[node.source - 1] && node.action.trim();
	};
	const from = endpoint(row.from);
	return !!from && (row.phase !== 'done' || !!row.event.trim()) &&
		(row.relation === 'single' || (!!endpoint(row.to) && from !== endpoint(row.to)));
}

function edgeKey(from: string, to: string, relation: PracticeReview['relation']): string {
	return JSON.stringify([from, to, relation]);
}

/**
 * 每次仅在当前授权对象中按用户确认的实践名归并，撤销、拆分、筛选时重新计算。
 * @param items - 宿主重新核验过的原始判断对象
 * @param reviews - 本面板内的人工记录，不能以文件数或动作次数替代
 * @param scope - 可选场景，空值表示所有场景
 * @returns 共同的事件范围、节点、关系及尚未核对的判断
 */
export function knowledgeGraph(items: readonly KnowledgeItem[], reviews: readonly PracticeReview[], scope = '') {
	const allowed = new Set(items);
	// 关键路径:比较宿主签发的对象身份，路径或标题相同的新版本不能继承旧判断。
	const active = reviews.filter(row => allowed.has(row.item) && valid(row));
	const reviewed = new Set(active.map(row => row.item));
	const pending = items.filter(item => !reviewed.has(item));
	const groups = new Map<string, PracticeReview[]>();
	const scopes = new Set<string>();
	for (const row of active) {
		if (row.scope.trim()) scopes.add(row.scope.trim());
		if (row.phase !== 'done') continue;
		const name = row.event.trim();
		if (!groups.has(name)) groups.set(name, []);
		groups.get(name)!.push(row);
	}
	const uncertain: string[] = [];
	const events: {name: string; reviews: PracticeReview[]}[] = [];
	for (const [name, records] of groups) {
		// 先归并再筛选，避免同一实践的反例因缺少场景标签而被悄悄移除。
		const tags = new Set(records.map(row => row.scope.trim()).filter(Boolean));
		if (scope && tags.size !== 1) uncertain.push(name);
		else if (!scope || tags.has(scope)) events.push({name, reviews: records});
	}
	const included = new Set(events.map(event => event.name));
	const visible = active.filter(row => row.phase === 'done' ? included.has(row.event.trim()) : !scope || row.scope.trim() === scope);
	const reading = new Set<string>();
	const nodes = new Map<string, GraphNode>();
	const edges = new Map<string, GraphEdge>();
	for (const row of visible) {
		const from = row.item.nodes[row.from]!;
		const to = row.relation === 'single' ? undefined : row.item.nodes[row.to];
		for (const point of to ? [from, to] : [from]) {
			const name = point.action.trim();
			if (!nodes.has(name)) nodes.set(name, {name, events: [], reviews: []});
			nodes.get(name)!.reviews.push(row);
			if (row.phase === 'reading') reading.add(row.item.paths[point.source - 1]!);
		}
		if (!to) continue;
		const symmetric = row.relation === 'analogy' || row.relation === 'contrast';
		const a = from.action.trim(), b = to.action.trim();
		const key = symmetric && b < a ? edgeKey(b, a, row.relation) : edgeKey(a, b, row.relation);
		if (!edges.has(key)) edges.set(key, {
			from: a, to: b, relation: row.relation, symmetric, reviews: [],
			support: [], against: [], conflict: [], missing: [],
		});
		edges.get(key)!.reviews.push(row);
	}
	for (const node of nodes.values()) {
		node.events = [...new Set(node.reviews.filter(row => row.phase === 'done').map(row => row.event.trim()))];
	}
	for (const edge of edges.values()) {
		const support = new Set<string>(), against = new Set<string>();
		for (const row of edge.reviews) {
			if (row.phase !== 'done' || row.vote === 'missing') continue;
			(row.vote === 'support' ? support : against).add(row.event.trim());
		}
		// 只有明确的反向先后顺序会否定原方向，不能把反向依赖、参与或目标当成反例。
		if (edge.relation === 'before') {
			const reverse = edges.get(edgeKey(edge.to, edge.from, edge.relation));
			for (const row of reverse?.reviews ?? []) {
				if (row.phase === 'done' && row.vote === 'support') against.add(row.event.trim());
			}
		}
		for (const {name} of events) {
			const bucket = support.has(name) ? (against.has(name) ? 'conflict' : 'support')
				: against.has(name) ? 'against' : 'missing';
			edge[bucket].push(name);
		}
	}
	return {events, pending, uncertain, scopes: [...scopes], nodes: [...nodes.values()], edges: [...edges.values()],
		readingSources: reading.size, visible};
}
