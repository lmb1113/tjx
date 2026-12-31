// 极简二叉最小堆（TypedArray 实现），供 Dijkstra 使用
export class MinHeap {
  constructor(cap = 2048) {
    this.k = new Float32Array(cap);
    this.v = new Int32Array(cap);
    this.n = 0;
    this.lastKey = 0;
  }

  clear() {
    this.n = 0;
  }

  _grow() {
    const k = new Float32Array(this.k.length * 2);
    const v = new Int32Array(this.v.length * 2);
    k.set(this.k);
    v.set(this.v);
    this.k = k;
    this.v = v;
  }

  push(key, val) {
    if (this.n === this.k.length) this._grow();
    let i = this.n++;
    const k = this.k;
    const v = this.v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }

  pop() {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    this.lastKey = k[0];
    const n = --this.n;
    if (n > 0) {
      const key = k[n];
      const val = v[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }
}
