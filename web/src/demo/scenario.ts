import { demoIdentities } from './catalog'
import profile from './latency-profile.json'
import { dayStart } from './timezone'

export interface Sample {
  age_seconds: number; model: string; identity: string; key: string; auth_type: number; failed: boolean
  latency_ms: number; ttft_ms: number; input_tokens: number; output_tokens: number; reasoning_tokens: number
  cache_read_tokens: number; cache_creation_tokens: number; total_tokens: number
}

const cumulative: number[] = []
const profileWeight = profile.cells.reduce((sum, cell) => { cumulative.push(sum + cell[0]); return sum + cell[0] }, 0)
// 固定种子，不从访问者读取网络身份；不均匀分布模拟工作峰值与短时突发。
const random = (seed: number) => {
  let value = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b)
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

export function generateSamples(now: number): Sample[] {
  const active = demoIdentities.filter(item => !item.disabled && !item.quotaErrorStatus), samples: Sample[] = []
  // 权重模拟不同团队的流量规模，同时每个短时预热周期都覆盖所有正常启用身份。
  const slots = active.flatMap(identity => Array.from({ length: identity.trafficWeight ?? 1 }, () => identity))
  let sequence = 0
  const add = (time: number) => {
    const i = sequence++, identity = slots[i % slots.length]
    const input = 255000 + Math.floor(random(i * 7 + 1) * 115000)
    const cacheRead = Math.floor(input * (0.885 + random(i * 7 + 3) * 0.08))
    const cacheCreation = Math.floor((input - cacheRead) * random(i * 7 + 4) * 0.3)
    // 按真实库联合分桶的权重选择；输出随 decode 时长缩放，不独立随机。
    const choice = random(i + 4301) * profileWeight
    const cell = profile.cells[cumulative.findIndex(weight => choice < weight)]
    const ttft = Math.max(1, Math.round(cell[1] * (0.95 + random(i + 8301) * 0.1)))
    const gap = Math.max(1, Math.round(cell[2] * (0.95 + random(i + 12301) * 0.1)))
    const output = Math.max(1, Math.round(cell[3] * gap / cell[2] * (0.97 + random(i + 16301) * 0.06)))
    samples.push({ age_seconds: (now - time) / 1000, identity: identity.id, auth_type: identity.authType,
      model: identity.models[i % identity.models.length], key: `key-${1 + Math.floor(random(i + 921) * 3)}`,
      failed: random(i + 375) < 0.025, latency_ms: ttft + gap, ttft_ms: ttft,
      input_tokens: input, output_tokens: output, reasoning_tokens: Math.floor(output * random(i + 231) * 0.65),
      cache_read_tokens: cacheRead, cache_creation_tokens: cacheCreation, total_tokens: input + output })
  }
  // 当天压缩到已过去的时间内，午夜首秒也不产生未来事件；最近 15 分钟覆盖全部正常启用身份。
  for (let offset = 0; offset >= -1; offset--) {
    const start = dayStart(now, offset), end = offset === 0 ? now : dayStart(now)
    for (let i = 0; i < 2400; i++) {
      const r = random((offset + 2) * 10000 + i)
      const fraction = i % 5 === 0 ? Math.pow(r, 0.48) : i % 3 === 0 ? Math.pow(r, 2.4) : r
      const time = offset === 0 && i < 450 ? end - Math.min(end - start, 15 * 60000) * r : start + (end - start) * fraction
      add(Math.max(start, Math.min(now, Math.floor(time))))
    }
  }
  // 其余历史覆盖一年，保留不同日的流量梯度而不膨胀明细。
  for (let offset = -2; offset >= -365; offset--) {
    const start = dayStart(now, offset), end = dayStart(now, offset + 1)
    const count = 8 + Math.floor(random(-offset * 91) * 17)
    for (let i = 0; i < count; i++) add(start + Math.floor(random(-offset * 100 + i) * (end - start)))
  }
  // 专门配置的失效演示凭据仅保留少量历史失败记录，不进入活跃成功流量槽位或实时回放。
  const todayStart = dayStart(now, 0)
  for (const invalid of demoIdentities.filter(item => item.quotaErrorStatus)) {
    const times = [
      now > todayStart ? Math.max(todayStart, now - 2 * 3600000) : todayStart,
      dayStart(now, -1) + 12 * 3600000,
    ]
    for (const [index, time] of times.entries()) {
      samples.push({
        age_seconds: (now - time) / 1000,
        identity: invalid.id,
        auth_type: invalid.authType,
        model: invalid.models[index % invalid.models.length],
        key: `key-${1 + (index % 3)}`,
        failed: true,
        latency_ms: 180 + index * 30,
        ttft_ms: 0,
        input_tokens: 0,
        output_tokens: 0,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        total_tokens: 0,
      })
    }
  }
  return samples.sort((a, b) => a.age_seconds - b.age_seconds)
}
