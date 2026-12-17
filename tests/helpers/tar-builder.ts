/**
 * @file tests/helpers/tar-builder.ts
 * @description 构造 tar/gzip 测试夹具 — 支持自定义 typeflag、声明大小与 PAX 头
 * @module tests/helpers/tar-builder
 */

import { gzipSync } from 'node:zlib';

/** 单条 tar 条目输入。 */
export interface TarEntryInput {
	/** tar 内路径(可含恶意写法,用于安全用例) */
	path: string;
	/** 文件内容 */
	data?: string | Uint8Array;
	/** typeflag:0/空=文件,5=目录,1=硬链接,2=符号链接,3/4/6=特殊设备,7=连续文件 */
	type?: string;
	/** 头里声明的 size(与 data 不一致时模拟 tar 头撒谎) */
	declaredSize?: number;
	/** 链接目标(type 1/2 用) */
	linkname?: string;
}

/**
 * 构造未压缩 tar 字节。
 */
export function buildTar(entries: TarEntryInput[]): Buffer {
	const blocks: Buffer[] = [];
	for (const entry of entries) {
		const data = toBuffer(entry.data);
		const size = entry.declaredSize ?? data.byteLength;
		blocks.push(buildHeader(entry, size));
		if (data.byteLength > 0) {
			// 关键路径:只写真实字节并按其长度补齐。declaredSize 大于真实长度时,
			// 解包方读不到声明的字节数,正好复现「tar 头撒谎 → 中止」。
			const padded = Buffer.alloc(Math.ceil(data.byteLength / 512) * 512);
			data.copy(padded);
			blocks.push(padded);
		}
	}
	blocks.push(Buffer.alloc(1024));
	return Buffer.concat(blocks);
}

/** 构造 gzip 压缩后的 tarball。 */
export function buildTarball(entries: TarEntryInput[]): Buffer {
	return gzipSync(buildTar(entries));
}

/** 构造 PAX 扩展头条目(x),自定义下一条目的 path/size。 */
export function buildPaxEntry(attributes: Record<string, string>): TarEntryInput[] {
	const records = Object.entries(attributes).map(([key, value]) => {
		const body = ` ${key}=${value}\n`;
		// 长度字段包含自身位数,迭代到稳定。
		let length = body.length + 1;
		while (`${length}${body}`.length !== length) {
			length = `${length}${body}`.length;
		}
		return `${length}${body}`;
	});
	return [{ path: 'PaxHeader', type: 'x', data: records.join('') }];
}

/** 把字符串/字节统一成 Buffer。 */
function toBuffer(data: string | Uint8Array | undefined): Buffer {
	if (data === undefined) return Buffer.alloc(0);
	return typeof data === 'string' ? Buffer.from(data, 'utf-8') : Buffer.from(data);
}

/** 写单个 512 字节 tar 头。 */
function buildHeader(entry: TarEntryInput, size: number): Buffer {
	const header = Buffer.alloc(512);
	header.write(entry.path, 0, 100, 'utf-8');
	writeOctal(header, 100, 8, 0o644);
	writeOctal(header, 108, 8, 0);
	writeOctal(header, 116, 8, 0);
	writeOctal(header, 124, 12, size);
	writeOctal(header, 136, 12, 0);
	header.write('        ', 148, 8, 'ascii');
	header.write(entry.type ?? '0', 156, 1, 'ascii');
	if (entry.linkname) header.write(entry.linkname, 157, 100, 'utf-8');
	header.write('ustar\0', 257, 6, 'ascii');
	header.write('00', 263, 2, 'ascii');
	// checksum:以空格填充的 checksum 字段参与计算
	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
	header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
	return header;
}

/** 写八进制字段(前导零 + NUL 结尾)。 */
function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
	const text = value.toString(8).padStart(length - 1, '0');
	buffer.write(`${text}\0`, offset, length, 'ascii');
}
