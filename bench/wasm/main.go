// Go WebAssembly 微基准：在道路图上反复执行 Dijkstra（浮点边权 + 二叉堆）
//
// 接口（都由 main 注册到 globalThis）：
//   goDijkstraInit(nodes, eU, eV, eW) -> true       图构建一次（含 JS->Go 数据拷贝）
//   goDijkstraRun(iters, stride) -> sum             只跑最短路，不再有数据拷贝
//   goDijkstra(nodes, iters, stride, eU, eV, eW)    一步到位（= Init + Run，含拷贝）
package main

import (
	"encoding/binary"
	"math"
	"syscall/js"
)

var (
	gNodes int
	gHead  []int32
	gTo    []int32
	gNext  []int32
	gW     []float32
	gDist  []float32
	gHeapV []int32
	gHeapK []float32
)

func build(this js.Value, args []js.Value) any {
	gNodes = args[0].Int()
	edgeU := js.Global().Get("Int32Array").New(args[1])
	edgeV := js.Global().Get("Int32Array").New(args[2])
	edgeW := js.Global().Get("Float32Array").New(args[3])
	ec := edgeU.Length()
	bu := make([]byte, ec*4)
	bv := make([]byte, ec*4)
	bw := make([]byte, ec*4)
	js.CopyBytesToGo(bu, js.Global().Get("Uint8Array").New(edgeU.Get("buffer"), edgeU.Get("byteOffset"), edgeU.Get("byteLength")))
	js.CopyBytesToGo(bv, js.Global().Get("Uint8Array").New(edgeV.Get("buffer"), edgeV.Get("byteOffset"), edgeV.Get("byteLength")))
	js.CopyBytesToGo(bw, js.Global().Get("Uint8Array").New(edgeW.Get("buffer"), edgeW.Get("byteOffset"), edgeW.Get("byteLength")))

	gHead = make([]int32, gNodes)
	for i := range gHead {
		gHead[i] = -1
	}
	gTo = make([]int32, ec*2)
	gNext = make([]int32, ec*2)
	gW = make([]float32, ec*2)
	k := int32(0)
	for i := 0; i < ec; i++ {
		u := int32(binary.LittleEndian.Uint32(bu[i*4:]))
		v := int32(binary.LittleEndian.Uint32(bv[i*4:]))
		w := math.Float32frombits(binary.LittleEndian.Uint32(bw[i*4:]))
		gTo[k] = v
		gW[k] = w
		gNext[k] = gHead[u]
		gHead[u] = k
		k++
		gTo[k] = u
		gW[k] = w
		gNext[k] = gHead[v]
		gHead[v] = k
		k++
	}
	gDist = make([]float32, gNodes)
	gHeapV = make([]int32, 0, gNodes*8)
	gHeapK = make([]float32, 0, gNodes*8)
	return true
}

func run(this js.Value, args []js.Value) any {
	iters := args[0].Int()
	stride := args[1].Int()
	nodes := gNodes
	head, to, nxt, ew := gHead, gTo, gNext, gW
	dist := gDist
	heapV, heapK := gHeapV[:0], gHeapK[:0]
	var sum float64

	for it := 0; it < iters; it++ {
		for i := range dist {
			dist[i] = 1e30
		}
		heapV = heapV[:0]
		heapK = heapK[:0]
		src := (it * stride) % nodes
		dist[src] = 0
		heapV = append(heapV, int32(src))
		heapK = append(heapK, 0)

		for len(heapV) > 0 {
			top := heapV[0]
			topKey := heapK[0]
			last := len(heapV) - 1
			lv := heapV[last]
			lk := heapK[last]
			heapV = heapV[:last]
			heapK = heapK[:last]
			if last > 0 {
				i := 0
				for {
					c := i*2 + 1
					if c >= last {
						break
					}
					if c+1 < last && heapK[c+1] < heapK[c] {
						c++
					}
					if heapK[c] >= lk {
						break
					}
					heapV[i] = heapV[c]
					heapK[i] = heapK[c]
					i = c
				}
				heapV[i] = lv
				heapK[i] = lk
			}
			if topKey > dist[top] {
				continue
			}
			for e := head[top]; e >= 0; e = nxt[e] {
				v := to[e]
				nd := topKey + ew[e]
				if nd < dist[v] {
					dist[v] = nd
					j := len(heapV)
					heapV = append(heapV, v)
					heapK = append(heapK, nd)
					for j > 0 {
						p := (j - 1) >> 1
						if heapK[p] <= nd {
							break
						}
						heapV[j] = heapV[p]
						heapK[j] = heapK[p]
						j = p
					}
					heapV[j] = v
					heapK[j] = nd
				}
			}
		}
		for i := 0; i < nodes; i++ {
			if dist[i] < 1e29 {
				sum += float64(dist[i])
			}
		}
	}
	return sum
}

func main() {
	js.Global().Set("goDijkstraInit", js.FuncOf(build))
	js.Global().Set("goDijkstraRun", js.FuncOf(run))
	select {}
}
