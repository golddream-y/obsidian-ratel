import { describe, expect, it } from 'vitest';
import { routeSend, decidePlacement } from '../../../src/core/session-run-registry';

describe('send routing', () => {
	it('routes to queue when the target session has an active run', () => {
		expect(routeSend(true)).toBe('enqueue');
		expect(routeSend(false)).toBe('start');
	});
	it('places over-cap runs into waiting', () => {
		expect(decidePlacement(4, 4)).toBe('waiting');
	});
});
