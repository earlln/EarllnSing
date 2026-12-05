// 유튜브 영상 정보: API 키 없이 oEmbed 로 제목·채널만 가져온다

import { httpGetJson } from './bridge.js';

/** 영상 정보: { id, title, channel } */
export async function videoInfo(id) {
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`;
  try {
    const o = await httpGetJson(url);
    return { id, title: o.title || '', channel: o.author_name || '' };
  } catch (e) {
    const msg = String(e.message || e);
    if (/40[13]/.test(msg)) throw new Error('앱에서 재생할 수 없게 막힌 영상이거나 비공개 영상입니다');
    if (/404/.test(msg)) throw new Error('영상을 찾을 수 없습니다 (삭제되었거나 비공개)');
    throw e;
  }
}
