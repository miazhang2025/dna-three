# dna-three — 技术规格 v0.1

2026-11-09 · Mia Zhang

> 本文件是设计文档，不是任务单。当前要做的事见 `docs/M0-TASK.md`。
> 第 14 节列出了尚未对照 OpenRigLogic 源码验证的假设；与源码冲突时以源码为准，并回来修改本文件。

## 1. 概述

这是一个 npm SDK：把 UE 里 MetaHuman 的 DCC Export 文件夹转成网页资产，并在任何 three.js 项目里加载、渲染，面部 rig 由 Epic 开源的 RigLogic（编译为 WASM）1:1 驱动。包名定为 `dna-three`（npm 上尚未被占用）。

**目标（v0.1）**

- 一条命令完成转换，三行代码完成加载，不需要 Blender，也不需要运行时依赖 UE。
- 面部 rig 的计算结果与 UE 一致（同一份 DNA、同一套 RigLogic）。
- 皮肤、眼球、牙齿、头发有一套默认可用的材质，WebGPU 为主，WebGL2 可回退。
- 支持四种输入：手动控制器、ARKit 52 表情、摄像头（MediaPipe）、预录动画曲线。

**非目标（v0.1 不做）**

- 在网页里创建或捏新角色。生成新身份依赖 Epic 未开源的数据和后端。
- groom 发丝渲染，只支持 hair cards。
- 身体的 corrective（RBF 姿态修正），身体先用普通蒙皮。
- 身体 LOD0。v0.1 的范围是头部 LOD0–3、身体 LOD1–3。头部 LOD0 必须保留，因为 blendshape 只存在于 LOD0（见第 13 节"已决定"）；身体 DNA 没有 blendshape，LOD0 只是更重的网格。
- 布料模拟、物理头发、Pixel Streaming。

## 2. 背景

两件事让这个 SDK 现在可以做：授权放开了，面部 rig 的核心库开源了。

- **授权**：2025 年 6 月起，MetaHuman 角色可以用在任何引擎和 DCC 软件里，包括商业项目；年收入超过 100 万美元且在 UE 外渲染时才需要 UE seat license（[CG Channel](https://www.cgchannel.com/2025/06/you-can-now-sell-metahumans-or-use-them-in-unity-or-godot/)、[MetaHuman Licensing](https://www.metahuman.com/license)）。
- **OpenRigLogic**：MetaHuman 5.8 起，Epic 把 RigLogic 和 DNA 两个 C++ 库以 MIT 协议开源，带 Python bindings，计算结果与 UE 运行时一致（[MetaHuman DevKit 文档](https://dev.epicgames.com/documentation/metahuman/metahuman-devkit-in-unreal-engine)、[EpicGames/OpenRigLogic](https://github.com/EpicGames/openriglogic)）。
- **官方网页入口已关闭**：MetaHuman Creator 网页版（云端串流，不是 WebGL）于 2026 年 11 月 5 日关闭（[Epic 论坛公告](https://forums.unrealengine.com/t/metahuman-creator-web-application-is-being-discontinued/2695297)）。

**现有项目与空缺**

| 项目 | 做了什么 | 缺什么 |
| --- | --- | --- |
| [ThreeNative `@threenative/metahuman`](https://github.com/ThreeNativeHQ/threenative/pull/378) | OpenRigLogic 编成 WASM，在浏览器 WebGPU 里驱动 Epic 的示例角色；中性姿态 870 个关节中 869 个误差在 0.1mm / 0.1° 内 | 是其游戏框架内的 sandbox 示例，不能单独安装；未涉及皮肤和头发渲染 |
| [Telegamez/mh-to-glb-anim-pipe](https://github.com/Telegamez/mh-to-glb-anim-pipe) | UE 里把表情烘成 51 个 ARKit blendshape，经 Blender 导出 GLB，附 three.js 查看器 | 不跑 RigLogic，表情精度受限；依赖 UE + Blender 管线 |
| [poly-hammer/character-dna-addon](https://github.com/poly-hammer/meta-human-dna-addon) | Blender 里 1:1 跑 RigLogic | 桌面端，不是 web |
| [QtMeshEditor](https://github.com/fernandotonon/QtMeshEditor/pull/1101) | `.dna` 直接转 `.glb`（骨骼 + 蒙皮 + morph） | 桌面工具，无贴图和材质 |

空缺是一个独立、可安装、带转换器和渲染材质的 three.js 包。WASM 这条路已被证明可行，差异化在渲染质量和开发者体验。

## 3. 使用流程

开发者只做三步：在 UE 里导出，跑一条转换命令，在 three.js 里加载。

1. **导出**：在 UE 5.8+ 的 MetaHuman Creator 里用 Export Tool 做 DCC Export，得到一个文件夹（头部 DNA、身体 DNA、贴图）。
2. **转换**：

   ```bash
   npx dna-three convert ./MyCharacter_DCC --out ./public/ada --lods 0,1,2,3
   ```

3. **加载**：

   ```js
   import { MetaHumanLoader } from 'dna-three/three';

   const character = await new MetaHumanLoader().loadAsync('/ada/character.json');
   scene.add(character);

   // 每帧
   character.controls.set('CTRL_expressions.jawOpen', 0.6);
   character.update(delta);
   ```

接摄像头只多两行：

```js
import { WebcamDriver } from 'dna-three/drivers';
character.driver = await WebcamDriver.create();
```

以上 API 名是设计稿，实现时以第 7 节为准。

## 4. 架构

SDK 分成四个入口：一个离线转换器，三个浏览器端模块。转换只发生一次，运行时不依赖 UE、Blender 或 Python。

```
构建时（离线或浏览器内）
  UE: DCC Export ──▶ converter ──▶ 网页资产
  head.dna/body.dna/贴图            character.json + 各 LOD 的 GLB + rig.bin + KTX2

运行时（浏览器）
  drivers ──▶ riglogic (WASM) ──▶ three 运行时 ──▶ 你的 three.js 场景
  摄像头/ARKit/曲线   控制器→关节/权重     骨骼/morph/材质     scene.add(character)
                         ▲                     ▲
                      rig.bin              GLB · KTX2
```

转换器产出的 `rig.bin` 交给 RigLogic，GLB 和贴图交给 three 运行时；drivers 每帧写控制器，RigLogic 算出关节和权重，three 运行时把结果写到骨骼、morph 和材质上。

| 入口 | 职责 | 依赖 |
| --- | --- | --- |
| `dna-three` (CLI) | DCC Export → GLB、`rig.bin`、KTX2、`character.json` | Node；DNA 库的 WASM 构建 |
| `dna-three/riglogic` | WASM 版 RigLogic 与 TS 封装 | 无 |
| `dna-three/three` | Loader、`MHCharacter`、morph 合成、全部材质 | three.js（peer）、`riglogic` |
| `dna-three/drivers` | ARKit 映射、摄像头、曲线回放、idle | `three`；MediaPipe 可选 |

## 5. 转换器（`dna-three convert`）

转换器直接读 DNA 文件生成网页资产，不经过 Blender 或 FBX。DNA 本身包含每级 LOD 的几何、骨骼、蒙皮权重和 blendshape 数据。

**输入**：DCC Export 文件夹（`head.dna`、`body.dna`、贴图）。

**输出**（一个目录）：

| 文件 | 内容 |
| --- | --- |
| `character.json` | 清单：版本、LOD 列表、各文件路径、mesh 名到材质类型的映射、控制器名列表 |
| `head.lodN.glb` / `body.lodN.glb` | 每级 LOD 一个 GLB：skinned mesh、骨骼、morph targets；Meshopt 压缩 |
| `head.rig.bin` | 只保留 RigLogic 计算需要的数据：要么是去掉 Geometry 层的 DNA（Descriptor、Definition、Behavior、RBF、ML、TwistSwing），要么是 `RigLogic::dump` 的优化后状态。M1 时比较体积和加载时间后决定 |
| `textures/*.ktx2` | 颜色、法线、粗糙度、皱纹（animated maps）贴图，Basis Universal 压缩 |

**规则**

- 坐标系以 DNA descriptor 里记录的为准，不假设。已知导出的 DNA 是 x 左、y 上、z 前（Y 向上），轴向与 glTF 相同，单位厘米/度。转换器据此转到 glTF（米、Y 向上）：轴向一致时只需把平移缩放 0.01，骨骼绑定姿态一并转换。RigLogic 输出的关节平移增量在运行时做同样的缩放，旋转增量从度转为弧度。DNA 库自带加载时的坐标转换（`dna::Configuration::coordinateSystemTransformPolicy`），M1 先评估能否直接用它。
- GLB 里的关节顺序和 morph 顺序与 DNA 索引一一对应，运行时按索引写入，不做字符串查找。
- Morph targets 体积是主要风险（全量导出可达数百 MB）。策略：只导出非零顶点的稀疏差值，写入自定义二进制块，运行时在 GPU 上合成（见第 7 节）。实测 fixture 的 blendshape 通道只存在于 LOD 0（LOD 1–7 为 0），转换器照实导出。所以 v0.1 的头部包含 LOD0，稀疏 morph 和 GPU 合成只作用于 LOD0；LOD1 及以上只有关节和皱纹贴图。
- 贴图默认降到 2K，可用 `--texture-size` 调整。
- 实现语言：TypeScript，DNA 库与 RigLogic 一起编成 WASM，不依赖 Python。同一份代码既是 Node CLI（npx 直接跑），也能在浏览器里运行：把 DCC Export 的 zip 拖进网页即可转换和预览。KTX2 编码用 Basis 的 WASM 编码器，比原生慢，浏览器里转一个角色可能要几十秒。

**不在 DNA 里的东西**：头发（hair cards）和服装不在 DNA 里，需要从 UE 单独导出。SDK 附带一个 UE 端的 Python 脚本，一次完成 DCC Export、hair cards 和服装的导出，放进同一个文件夹，转换器把它们绑到头部骨骼上。hair cards 的具体资产路径待实测（见第 13 节）。

## 6. RigLogic WASM 运行时（`dna-three/riglogic`）

RigLogic 用 Emscripten 编成一个 WASM 模块，每帧把控制器数值算成三组输出：关节增量、blendshape 权重、皱纹贴图权重。这个入口不依赖 three.js，可以单独用在其他引擎里。

**编译**

- 源码：OpenRigLogic 作为 git submodule，跟踪与 UE 版本对应的稳定分支（当前 `5.8`），锁定到具体 commit。上游没有 tag 和 release，稳定分支上每个 commit 对应一个 UE 热修版本。
- SIMD 构建：`-msimd128`，靠编译器对 RigLogic 标量路径做自动向量化，比无 SIMD 构建快约 2.4 倍。上游手写的 SSE 路径（`RL_BUILD_WITH_SSE`，Emscripten 会把 SSE intrinsics 映射到 SIMD128）在 M0 实测中速度相同、输出逐位一致，但 wasm 大约 69 KB，所以默认不编进去（`DT_RL_SSE=OFF`）。上游的运行时 CPU 检测在 WASM 里不可用，统一关闭（`RL_DISABLE_RUNTIME_FEATURE_DETECTION`）。另出一个无 SIMD 的回退构建。单线程，不用 SharedArrayBuffer，避免跨域隔离的部署要求。
- 配置时必须开 `READ_ONLY_SOURCE_TREE=ON`，否则上游会在 submodule 里重新生成头文件。
- 只导出一层薄的 C 接口，不用 embind，控制体积。

**API**

```ts
const rig = await RigLogic.create(rigBinArrayBuffer);

rig.rawControlCount;        // 输入维度
rig.rawControls;            // Float32Array，直接指向 WASM 内存
rig.setLOD(1);
rig.evaluate();

rig.jointDeltas;            // Float32Array，相对中性姿态的增量；默认 Euler 模式每关节 9 个值
                            // [tx ty tz rx ry rz sx sy sz]，单位沿用 DNA（cm、度）；覆盖全部关节，当前 LOD 外的关节不写入
rig.blendShapeWeights;      // Float32Array
rig.animatedMapWeights;     // Float32Array
rig.dispose();
```

- 输入输出都是指向 WASM 线性内存的视图，每帧零分配、零拷贝。
- 同时提供 GUI 控制器到 raw 控制器的映射（上游是 `RigLogic::mapGUIToRawControls(instance)`），让 faceboard 滑杆和 MetaHuman Animator 曲线都能直接驱动。
- 上游 `rl4::Configuration` 决定输出布局和数值（旋转表示、半精度浮点、剪枝阈值）。WASM 版与参考数据必须用同一套配置，M0 用上游默认值，不开半精度。

**验证**

- 用 Python bindings 对同一份 DNA 生成参考数据：随机控制器输入 1,000 组加全 0、全 1 两组，在 LOD 0 和 LOD 1 上记录三组输出。（Python 只用于开发期生成参考数据，不是 SDK 的依赖。）
- WASM 输出与参考逐元素对比，容差 1e-5（绝对误差）。参考 bindings 用 `-ffp-contract=off` 编译，与 WASM（没有 FMA）的算术一致；fixture 头里记录这一点，测试会拒绝旧格式的 fixture。CI 只跑不需要授权资产的测试，对比测试在本地跑。
- 验收用完整的头部 DNA（优先用自己导出的角色）。Fab 上的 OpenRigLogic Sample Content 只有很少的控制器和关节，只用于冒烟测试。资产都不进仓库。

## 7. three.js 运行时（`dna-three/three`）

`MetaHumanLoader` 返回一个 `MHCharacter`（继承 `Object3D`），用户每帧调用一次 `update(delta)`，其余由 SDK 处理。three.js 是 peer dependency，最低版本在 M1 时按当时的稳定版确定。

```ts
class MetaHumanLoader extends Loader {
  loadAsync(url: string, opts?: { lods?: number[]; body?: boolean }): Promise<MHCharacter>;
}

class MHCharacter extends Object3D {
  readonly rig: RigLogic;
  readonly controls: MHControls;        // set(name, v) / get(name) / names / raw
  readonly skeleton: Skeleton;
  driver: MHDriver | null;              // 可选：每帧自动写 controls
  lod: number | 'auto';
  lookAt(target: Vector3): void;        // 眼球注视
  update(delta: number): void;
  dispose(): void;
}
```

**每帧 `update` 的顺序**

1. `driver.update(controls, delta)`（如果有 driver）。
2. `rig.evaluate()`。
3. 关节：中性姿态 + `jointDeltas`，按索引写入骨骼的本地变换。平移从厘米转为米，Euler 旋转从度转为弧度，旋转顺序按 DNA descriptor（fixture 为 xyz）。只遍历当前 LOD 的关节索引。
4. Blendshape：权重写入 morph 合成。
5. 皱纹：`animatedMapWeights` 写入皮肤材质的 uniform 数组。

**Morph 合成**

three.js 自带的 morph targets 不适合几百个稀疏 blendshape。SDK 用自己的路径：

- **WebGPU**：compute pass 把当帧激活的稀疏差值累加成一张顶点偏移 buffer，顶点着色器只读一次。
- **WebGL2 回退**：差值存成数据纹理，每帧只取权重最大的 N 个（默认 16）在顶点着色器里叠加。

**LOD**

- `lod: 'auto'` 按屏幕占比切换；切换时同时调用 `rig.setLOD`，让 RigLogic 跳过该 LOD 不存在的关节和 blendshape。
- LOD 文件按需加载，先显示最低一级。

**头与身体**

头和身体是两套骨骼。运行时把头部骨骼中与身体同名的关节（脊柱、颈部）每帧同步到身体骨骼，身体动画用标准 `AnimationMixer`。

## 8. 渲染

材质全部用 TSL 写，主线是 `WebGPURenderer`，它在不支持 WebGPU 的浏览器上回退到 WebGL2，一套 shader 两端可用。旧的 `WebGLRenderer` 不支持。

| 材质 | v0.1 做法 | 之后再做 |
| --- | --- | --- |
| 皮肤 | 预积分次表面散射（按曲率查 LUT）、双层高光、法线 + 微细节法线、皱纹贴图按 `animatedMapWeights` 混合 | 屏幕空间 SSS、透射 |
| 眼球 | 角膜折射（视差近似）、虹膜与巩膜分层、角膜高光、眼睑投在眼球上的遮蔽（occlusion mesh） | 焦散 |
| 牙齿与口腔 | 标准 PBR + 口腔内按深度压暗 | 牙齿次表面散射 |
| 睫毛、眉毛 | alpha-to-coverage 的 cards | — |
| 头发 | hair cards：各向异性高光（Kajiya-Kay）、alpha-to-coverage、按深度预排序 | Marschner 高光、发丝 |
| 身体、服装 | `MeshPhysicalNodeMaterial` | — |

**约束**

- 所有材质都能在用户自己的灯光和环境贴图下工作，不自带灯光设置。
- 每个材质导出为独立的 node material 类，用户可以替换或继承。
- 随包附一个参考灯光场景（examples 里），用来和 UE 截图做对比。

这一节是整个 SDK 里最依赖人眼判断的部分。验收方式：同一角色、同一机位、近似灯光下，与 UE 截图并排对比，由 Mia 定是否过关。

## 9. 输入驱动（`dna-three/drivers`）

Driver 是一个小接口：每帧往 `controls` 里写值。用户可以自己实现，也可以叠加多个。

```ts
interface MHDriver {
  update(controls: MHControls, delta: number): void;
  dispose?(): void;
}
```

| Driver | 输入 | 说明 | 版本 |
| --- | --- | --- | --- |
| `ARKitDriver` | 52 个 ARKit blendshape 系数 | 核心映射表：ARKit 52 → MetaHuman 控制器。其他 driver 都复用它 | v0.1 |
| `WebcamDriver` | 摄像头 | MediaPipe Face Landmarker 输出 ARKit 系数 + 头部姿态，经平滑后交给 `ARKitDriver`。MediaPipe 是可选依赖，按需加载 | v0.1 |
| `CurveDriver` | 预录的控制器曲线 | 回放 MetaHuman Animator 从 UE 导出的动画曲线；转换器负责把曲线转成紧凑的二进制 | v0.1 |
| `IdleDriver` | 无 | 眨眼、微小的眼球扫视、呼吸，避免角色静止时僵硬 | v0.1 |
| `AudioDriver` | 音频流或音素时间轴 | 口型（viseme）→ 控制器。先支持外部给的 viseme 时间轴，实时音频分析后做 | v0.2 |

## 10. 性能与体积目标

以下是 v0.1 的目标值，不是实测值；M1 结束时用实测数据校准一次。

| 指标 | 目标 |
| --- | --- |
| 帧率，M1 MacBook Air，单角色 LOD1，1080p | 60 fps |
| 帧率，M1 MacBook Air，单角色头部 LOD0（782 个 blendshape 走 GPU 合成），1080p | 60 fps（M3 验证） |
| 帧率，近两年的中端手机，单角色 LOD3 | 30 fps |
| `rig.evaluate()` 单次耗时（LOD1，桌面） | ≤ 1 ms |
| WASM 体积（gzip） | ≤ 400 KB |
| JS 运行时体积（gzip，不含 three.js 和 MediaPipe） | ≤ 60 KB |
| 首屏可见（最低 LOD + 1K 贴图）下载量 | ≤ 8 MB |
| 完整 LOD1 + 2K 贴图下载量 | ≤ 30 MB |
| 显存占用（LOD1，2K） | ≤ 500 MB |

## 11. 里程碑

六个里程碑按顺序做，M0–M1 是技术验证，M3 最耗时。时长按全职投入估算。

| 里程碑 | 交付 | 验收标准 | 估时 |
| --- | --- | --- | --- |
| M0 RigLogic 进浏览器 | OpenRigLogic（RigLogic + DNA 库）的 Emscripten 构建、C 接口、TS 封装 | 1,000 组随机输入下，WASM 输出与 Python bindings 误差 ≤ 1e-5；`evaluate()` ≤ 1 ms | 2–3 天 |
| M1 能动的脸 | 最小转换器（DNA → GLB + rig.bin）、`MHCharacter`、faceboard 滑杆 demo | 自己导出的角色在头部 LOD1（只有关节驱动，UE 在这一级也是如此）用滑杆做出全部表情，无穿模、无错位；用标准 PBR 材质。LOD0 的 blendshape 放到 M2 | 3–5 天 |
| M2 完整转换器 | 多 LOD（含头部 LOD0）、KTX2、稀疏 morph（LOD0 的 782 个 blendshape）、身体、UE 导出脚本、浏览器内拖拽转换、`character.json` | 自己从 UE 导出的 3 个不同角色都能一条命令转换并正确加载 | 1–2 周 |
| M3 渲染 | 皮肤、眼球、牙齿、头发材质；GPU morph 合成；皱纹贴图（导出里有就接入） | 与 UE 截图并排对比通过 Mia 的目测；达到第 10 节的桌面帧率目标 | 3–6 周 |
| M4 驱动 | `ARKitDriver`、`WebcamDriver`、`CurveDriver`、`IdleDriver` | 摄像头实时驱动，端到端延迟目测可接受，口型与眨眼不抖动 | 1–2 周 |
| M5 发布 | npm 包、文档站、三个示例（滑杆、摄像头、动画回放）、移动端测试 | 新项目按 README 在 10 分钟内跑起来；达到第 10 节全部目标或写明差距 | 1–2 周 |

合计约 7–13 周。M1 完成后就有可以公开展示的 demo。

## 12. 授权与命名

SDK 代码以 MIT 发布，不分发任何 MetaHuman 角色资产；用户用自己从 UE 导出的角色，授权义务在用户一侧。以下是对公开条款的理解，不是法律意见，发布前值得对照 UE EULA 原文确认一遍。

- **OpenRigLogic**：MIT。随包分发 WASM 时保留 Epic 的版权声明和许可证文本。
- **角色资产**：用户在 UE 外渲染 MetaHuman 受 UE EULA 约束（年收入 100 万美元以上需要 seat license）。README 里写明这一点。
- **示例资产**：Fab 上的 OpenRigLogic Sample Content 按 Fab Standard License 授权，不放进仓库或 npm 包。该许可证不允许单独分发资产，而网页 demo 的文件谁都能下载，所以示例角色只用于本地测试和 CI；公开 demo 用自己在 MetaHuman Creator 里做的角色。
- **命名**：MetaHuman 和 RigLogic 是 Epic 的商标。包名和项目名不直接使用，描述里写 "for MetaHuman characters"，并加一句与 Epic 无关联的声明。

## 13. 风险与未决问题

**风险**

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 皮肤渲染达不到可接受的质量 | 恐怖谷，SDK 没人用 | M3 留最长时间；先做预积分 SSS 这种成熟方案；每次迭代都和 UE 截图对比 |
| Morph 数据太大或合成太慢 | 加载慢、移动端掉帧 | 稀疏存储 + GPU 合成；移动端默认 LOD3；M1 就测体积 |
| LOD0↔LOD1 切换时 blendshape 整体消失，表情跳变 | 近景可见的"跳一下" | `lod: 'auto'` 在 0 和 1 之间加滞回，切换时让 LOD0 的 blendshape 权重在几帧内淡出；M3 目测 |
| 坐标系或关节空间转换出错 | 脸部错位，难调试 | M0 的数值对比 + M1 用极端表情逐个目测 |
| Epic 更新 DNA 格式或 RigLogic | 新版角色加载失败 | submodule 锁版本；`character.json` 记录 DNA 版本；CI 跟踪上游 |
| Epic 自己出 web 运行时 | 项目被官方方案取代 | 无法控制；尽早发布，渲染和 drivers 部分仍有独立价值 |

**未决问题**

- [ ] DCC Export 文件夹的确切结构和贴图命名：官方文档只说是 .dna、.png、.json，需要在 UE 5.8 里导出一次来确认。
- [ ] Hair cards 和服装在组装后的角色里是哪些资产、怎么用 Python 导出：随上一条一起实测。
- [ ] 皱纹贴图在 DCC Export 里是否齐全，与 `animatedMapWeights` 如何对应。不阻塞 M1–M2；不齐全则由 UE 导出脚本从材质里单独导出。（2026-11-26：自己导出的角色里有 `T_Face_Basecolor_Animated_CM1–3` 和 `T_Face_Normal_Animated_WM1–3`；DNA 有 82 个 animated map，只在 LOD 0–1 上。对应关系待查。）
- [ ] M1 需要确认：DNA 的 Geometry 层里 blendshape target 是否也只挂在 LOD0 的网格上（M0 只看了 behavior 层的通道映射）。
- [ ] 在 npm 上占住 `dna-three` 这个包名。

**已决定（2026-11-26，M0 之后）**

- 头部 LOD0 纳入 v0.1：实测 782 个 blendshape 通道全部只在 LOD0，不做 LOD0 等于不用 blendshape。身体仍是 LOD1–3。M1 在 LOD1 验收，LOD0 和稀疏 morph 在 M2 接入。
- 精度对比的参考数据用 `-ffp-contract=off` 编译的上游 Python bindings 生成，容差保持 1e-5（绝对误差）。WASM 没有 FMA，默认编译的原生参考会把 `a*b+c` 融合成 FMA，自身就偏 2.19e-4；关闭后 WASM 误差 ≤ 3.81e-6。见 `docs/M0-REPORT.md`。

**已决定（2026-11-09）**

- 包名：`dna-three`。
- 转换器从第一天就做成纯 Node/WASM，不依赖 Python，并支持在浏览器里直接转换。
- Hair cards 和服装由随 SDK 附带的 UE Python 脚本导出。
- 公开 demo 用自制角色，Fab 示例只用于本地测试和 CI。
- macOS 可用：MetaHuman Creator 从 UE 5.7 起支持 macOS，捏脸和导出不受限。

## 14. 未验证的假设

以下内容写 spec 时没有对照 OpenRigLogic 的源码或真实导出文件核实。实现前先查证；与事实不符时修改本文件，不要让代码去迁就 spec。

2026-11-26 M0 第 1 步逐条核对（上游 `5.8` 分支 `d3d329bb`，fixture 为 `assets/export/Test/Test_Head.dna`；细节见 `docs/NOTES-openriglogic.md`）：

| 假设 | 结论 | 依据 |
| --- | --- | --- |
| 关节输出"每关节 9 个值（平移、旋转、缩放）"，旋转表示与单位 | **部分正确**：9 个值只是默认值。`Configuration::rotationType` 为 `EulerAngles` 时 9 个 `[tx ty tz rx ry rz sx sy sz]`，为 `Quaternions` 时 10 个 `[tx ty tz qx qy qz qw sx sy sz]`。单位沿用 DNA 自身（fixture 为厘米、度），RigLogic 不做转换。输出是相对中性姿态的增量 | `include/riglogic/riglogic/Configuration.h`、`src/riglogic/joints/JointsFactory.cpp`、`src/riglogic/joints/cpu/CPUJointsOutputInstance.cpp`；全零输入下 fixture 输出全为 0 |
| `mapGUIToRawControls` 的名称与调用方式；`setLOD` 是状态还是 `evaluate` 参数 | **已确认**：`RigLogic::mapGUIToRawControls(RigInstance*)` 存在（另有 `mapRawToGUIControls`），是 `RigLogic` 上的方法，参数是 instance。`setLOD` 是 `RigInstance` 上的状态 | `include/riglogic/riglogic/RigLogic.h`、`RigInstance.h` |
| DNA 按 LOD 组织几何等数据；能否只保留 behavior 层另存为 `rig.bin` | **部分确认**：读取时可以只加载 behavior 相关层、跳过 Geometry（`DataLayer`），也可以按 LOD 读取。另存方式未验证：可以用 `BinaryStreamWriter` 写出不含几何的 DNA，也可以用 `RigLogic::dump/restore` 存优化后的状态。M1 时二选一 | `include/dna/Configuration.h`、`include/dna/BinaryStreamReader.h`、`include/riglogic/riglogic/RigLogic.h` |
| DNA 坐标系与单位（假设 Z 向上、厘米），关节增量所在空间 | **错误**：坐标系写在每个 DNA 的 descriptor 里，fixture 头和身体都是 **x 左、y 上、z 前（Y 向上）**，轴向与 glTF 相同，单位厘米、度，旋转顺序 xyz。增量相对各关节的中性局部变换（局部空间的最终确认留到 M1 目测） | `include/dna/layers/DescriptorReader.h`；fixture 实测 |
| 高编号 LOD 不带或少带 blendshape | **已确认，而且更极端**：fixture 的 782 个 blendshape 通道全部只在 LOD 0 上，LOD 1–7 为 0。因此 v0.1 把头部 LOD0 纳入范围（第 13 节"已决定"） | `RigLogic::getBlendShapeChannelIndicesForLOD`；fixture 实测 |
| 控制器命名（`CTRL_expressions.jawOpen`）只是示意 | **格式已确认**：raw 控制器为 `CTRL_expressions.<名字>` 251 个，外加 12 个关节四元数分量（`<关节>.qx/qy/qz/qw`，供 RBF 使用）。GUI 控制器（174 个）是 faceboard 名（`CTRL_<side>_<part>.<axis>` 形式） | fixture 实测 |
| DCC Export 文件名 `head.dna`、`body.dna` 是示意 | **错误**：实际为 `<角色名>_Head.dna` / `<角色名>_Body.dna`，转换器不能写死文件名 | fixture 实测 |
| 第 10 节的数字没有实测依据 | **部分已测**：`evaluate()` 在 LOD1、Apple M5 上中位数 41 µs（Node 和 Chromium 都是），目标 ≤ 1 ms；WASM gzip 206 KB，目标 ≤ 400 KB；RigLogic 的 JS 封装加 glue 约 5.7 KB（gzip）。其余各项留到 M1 | `docs/M0-REPORT.md` |
