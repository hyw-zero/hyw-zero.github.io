---
title: 'LPDDR5 验证入门：开行、读写、训练与 Synopsys SVT VIP 用法'
date: 2026-11-30 10:00:00
categories:
  - IC验证
tags:
  - LPDDR5
  - Synopsys VIP
  - SVT VIP
  - UVM
  - DDR
description: 从 Bank 状态机、开行/关行、读写时序和训练流程出发，结合 Synopsys SVT VIP 搭建可调试、可收敛的 LPDDR5 UVM 验证环境。
encryption: true
---

LPDDR5 是移动端、车载和边缘计算芯片里非常常见的一类外存接口。它的单引脚速率从 LPDDR4X 的 4266 Mbps 提升到 6400 Mbps，同时又增加了 WCK 独立数据时钟、链路 ECC、Bank Group、深度睡眠、Data Copy 等新特性。对做数字验证的人来说，LPDDR5 的难点并不只是“命令更多了”，而是协议、时序、训练、低功耗状态和 PHY 边界交织在一起：很多问题在单纯的总线事务层面看不出来，必须结合初始化流程、WCK 同步、刷新和电源状态一起分析。

这篇文章面向已经了解 SystemVerilog 和 UVM 基本概念、但还没有完整做过 LPDDR5 验证的读者。内容分为两部分：前半部分梳理 LPDDR5 的协议要点，后半部分介绍 Synopsys SVT VIP 的典型集成方式、配置方法、常用调试手段和测试用例设计。本文以 JEDEC JESD209-5C 和常见的 SVT LPDDR VIP 版本为背景；不同 VIP 版本的类名、字段和端口可能略有差异，实际使用时请以安装目录下的 class reference、example 和 release note 为准。

这次整理把协议部分拆得更细：先从 ACT/PRE 讲清 Bank 状态机和“开行”到底做了什么，再沿着 RD/WR 走一遍 DQ、DMI、RDQS 的数据路径、延迟和方向切换，最后把 CBT、WCK2CK leveling、DCA/DCM、Read gate、Read/Write DQ 训练串起来。文中配了地址映射、2 CK 命令、Bank 状态机、行命中/缺失、读写方向切换、DBI/Mask/ECC、读眼图、低功耗与刷新、VIP 拓扑、异常全景等十几张示意图，以及上电训练流程和一次完整访问波形，方便把文字和波形对照着看。图较多，建议点击图片查看原图；所有时序数值仅用于说明相对关系，实际以 part number 的 timing 表为准。这样再看 VIP 的配置和波形，就不会只停留在“能跑通”的层面，而是能判断“哪一步没做对”。

<!-- more -->

## 一、为什么 LPDDR5 验证值得单独学习

很多初学者第一次接触 DDR 类接口时，会把它当成一个“带时序的 SRAM”：给地址、给数据、等 ready，似乎就结束了。但 LPDDR5 不是这样。它至少包含以下几层需要分别理解的内容。

第一层是协议层。LPDDR5 的命令、模式寄存器、Bank 状态机、刷新管理和低功耗状态都有自己的规则。比如一条读命令并不是发出去就一定能立刻返回数据，它受 tRCD、RL、WCK 同步状态、Bank 是否打开、刷新是否正在进行等因素影响。验证环境如果只检查“读到的数据对不对”，很容易漏掉命令非法、时序越界和状态机死锁。

第二层是时钟与数据层。LPDDR5 引入了独立的 WCK 时钟，WCK 与 CK 之间可以是 2:1 或 4:1 的关系。数据在 DQ 上传输时，写方向用 WCK 采样，读方向由 DRAM 用 WCK 驱动 DQ，同时返回 RDQS。WCK 与 CK 的相位关系、WCK2CK 同步、读写的 preamble/postamble、DQS 与 DQ 的 skew，都会影响数据是否正确。对 VIP 来说，这些通常由 memory model 和时序检查器处理；对验证工程师来说，必须知道哪些现象是协议问题，哪些是 PHY 训练或板级延迟问题。

第三层是训练与初始化。LPDDR5 上电后不能直接读写，需要经过复位、模式寄存器配置、ZQ 校准、WCK2CK 同步、命令总线训练、写均衡、读训练、VREF 训练等一系列步骤。训练没有做好，后面的功能测试会以“随机读错”的形式出现，非常难定位。VIP 通常支持完整初始化和 bypass 初始化两种模式，初学者很容易一直用 bypass，结果把初始化相关的 bug 全部跳过。

第四层是低功耗与可靠性。LPDDR5 有 Power-Down、Self-Refresh、Deep Sleep、DVFS 等状态，还有链路 ECC、Write-X、Data Copy、DBI、RFM 等特性。这些特性往往跨多个模块，单靠一个事务级 scoreboard 很难覆盖，需要针对状态转换、错误注入和边界条件单独设计用例。

所以，LPDDR5 验证更像是一个“小型子系统验证”项目：你要同时理解协议、PHY 接口、控制器行为和 memory model 的能力边界。SVT VIP 能帮你省掉大量协议建模工作，但它不能替代你对协议的理解。VIP 的配置越贴近真实器件，验证结果才越可信。

## 二、LPDDR5 的关键变化速览

在进入细节之前，先把 LPDDR5 相对 LPDDR4X 的主要变化列出来。下面这张表是“验证视角”的总结，不是完整的规格书。

| 维度 | LPDDR4X | LPDDR5 | 验证关注点 |
| --- | --- | --- | --- |
| 单引脚速率 | 最高约 4266 Mbps | 最高 6400 Mbps，LPDDR5X 可到 7500/8533/9600 Mbps | 速度等级、tCK、时序参数是否匹配 part number |
| 数据时钟 | 以 DQS 为主 | 增加独立 WCK，WCK:CK 支持 2:1/4:1 | WCK2CK 同步、WCK 停止/启动、读写时钟切换 |
| Bank 组织 | 8 Bank 为主 | 8 Bank、16 Bank、Bank Group 模式 | 地址映射、Bank 冲突、tRRD/tFAW |
| 命令/地址 | CA[5:0] 等 | CA[6:0]，命令编码更丰富 | 命令解析、CA 训练、命令总线时序 |
| 数据可靠性 | 常规 DBI、ODT | 链路 ECC、DBI、Write-X、Data Copy | 错误注入、ECC 校验、数据一致性 |
| 低功耗 | Power-Down、Self-Refresh、DVFS | 增加 Deep Sleep、DVFSC、更细的刷新管理 | 状态转换、刷新插入、退出延迟 |
| 训练 | 写均衡、读训练、ZQ | CBT、WCK-DQ、RDQS Toggle 等更多训练 | 训练序列、超时、失败恢复 |
| 封装形态 | 单通道/多通道 | 单/双通道，x8/x16/mixed mode | 通道数、位宽、地址空间拆分 |

这张表里最容易被低估的是 WCK。LPDDR5 的 CK 主要负责命令/地址，WCK 主要负责数据。读操作时，DRAM 需要先让 WCK 稳定，再按 RL 返回数据；写操作时，控制器要按 WL 把数据和 WCK 对齐。WCK 不是“永远在跑”的时钟，它可以在空闲时停止，以降低功耗。也正因为如此，WCK 的启动、停止、同步和相位调整本身就是一组很重要的验证场景。

另一个容易出错的地方是“速率”和“时序”的对应关系。LPDDR5 的 6400 Mbps 是数据率，对应的 WCK 频率、CK 频率、tCK 以及各个时序参数都要按具体 part number 和 speed bin 计算。VIP 里如果只设置了数据率，却没有正确加载 part number 的时序文件，检查器可能会用一套“看起来合理但不对”的参数做检查，最后出现大量假错或漏检。

## 三、通道、Rank、Bank 与地址映射

LPDDR5 的存储组织可以按下面的层次理解：

```text
Package
  └── Channel 0 / Channel 1
        └── Rank 0 / Rank 1
              └── Bank Group 0..N
                    └── Bank 0..3
                          └── Row
                                └── Column
```

实际器件不一定包含所有层次。常见 LPDDR5 器件以 x16 通道为基本单位，封装内可以有两个独立通道；也支持 x8 的 byte mode 和 mixed mode。Rank 的数量、Bank 的数量、Bank Group 的划分方式，都要以具体 part number 为准。验证环境里如果把通道数或 Rank 数配错，最直接的现象就是地址空间重叠、访问越界或者某些 Bank 永远访问不到。

### 3.1 命令集

LPDDR5 的命令大致可以分为以下几类：

- 模式寄存器访问：MRW、MRR。用于配置读延迟、写延迟、preamble/postamble、ODT、DBI、刷新速率等。
- 存储阵列访问：ACT、PRE、RD、WR、MWR（Masked Write）。ACT 打开某个 Bank 的某一行，RD/WR 在该行内读写，PRE 关闭行。
- 刷新：REF（All-Bank Refresh）、Per-Bank Refresh、RFM（Refresh Management）。刷新会占用 Bank，和正常访问争抢时间。
- 低功耗：PDE/PDX（Power-Down Entry/Exit）、SRE/SRX（Self-Refresh Entry/Exit）、DSM（Deep Sleep Mode）。
- 校准与训练：ZQ 校准、WCK2CK 同步、CBT（Command Bus Training）、Write Leveling、WCK-DQ Training、RDQS Toggle 等。
- 特殊功能：Write-X、Data Copy、MPC（Multi-Purpose Command）等。

对验证工程师来说，不需要一开始就背下所有命令编码，但必须知道每条命令会改变哪些状态。例如 ACT 会打开一行，PRE 会关闭一行，REF 会让所有 Bank 进入刷新状态，PDE 会让通道进入低功耗状态。VIP 的 protocol checker 会根据这些状态检查命令是否合法；测试用例则要主动构造“合法但边界”的组合，比如在刷新前后访问、在 Power-Down 退出后立刻读写、在 Bank 冲突时插入其他 Bank 的访问。

### 3.2 地址映射

LPDDR5 的地址通常由 Rank、Bank Group、Bank、Row、Column 组成。不同的系统会把物理地址映射成不同的顺序，常见的映射策略包括：

- 低位交错到 Channel，用来把流量分散到两个通道。
- 中间位映射到 Bank/Bank Group，用来减少 Bank 冲突。
- 高位映射到 Row，低位映射到 Column。

验证环境里一般不需要自己实现完整的地址译码，但需要保证 DUT 和 VIP 对地址空间的理解一致。比如 DUT 把地址 0x8000_0000 映射到 Channel 1 的 Rank 0 Bank 3，而 VIP 配置成单通道，那么 scoreboard 就会看到“写进去的数据读不出来”。这类问题看起来像数据错误，实际上是地址映射或通道配置错误。

[![LPDDR5 地址层级与 Bank 模式译码](/uploads/lpddr5/address-map.svg)](/uploads/lpddr5/address-map.svg)

图中把地址层级和三种 Bank 模式的位域拆开画在一起：Channel/Rank 决定选哪个 die 和哪组 CS，BG/BA 决定 Bank，Row/Column 决定 Bank 内的位置，最后几位决定 burst 内的偏移。BG 模式有 BG[1:0]+BA[1:0]，16B 模式只有 BA[3:0]，8B 模式只有 BA[2:0]；同一组物理地址在不同模式下译码出的 Bank 号不同。

一个具体的“地址别名”例子：DUT 按 BG 模式把 bit[8:7] 当 BG、bit[6:5] 当 BA，VIP 却按 16B 模式把 bit[8:5] 整体当 BA。DUT 以为在访问 BG1/BA2，VIP 可能译成 BA10，数据写到了另一个 Bank。读回时如果那个 Bank 恰好有旧数据，就会看到“数据错但地址没越界”；如果旧数据是 X，就会看到 X 传播。判断方法很简单：在 scoreboard 里同时打印 DUT 侧的物理地址、VIP 解析出的 BG/BA/row/col，以及后门读到的实际 Bank，三者对不上就是映射问题，不是 DRAM 数据保持问题。

### 3.3 Bank 模式、页大小与容量

LPDDR5 的一个 x16 通道内部有 16 个 Bank，但并不是只能按一种方式组织。JEDEC 定义了三种 Bank 模式，通过 MR3 在初始化阶段选择（默认通常是 16 Bank 模式）：

| 模式 | 组织方式 | 每次访问激活的 Bank | 原生 Burst | 页大小 | 适用速率 |
| --- | --- | --- | --- | --- | --- |
| 16 Bank | 16 个独立 Bank | 2 个 | BL16/BL32 | 2 KB | ≤ 3200 Mbps |
| Bank Group | 4 个 Bank Group × 4 Bank | 2 个 | BL16/BL32 | 2 KB | > 3200 Mbps |
| 8 Bank | 两个 Bank 合并成一个 | 4 个 | 固定 BL32 | 4 KB | 全速率 |

这张表解释了为什么 LPDDR5 的“Bank 数”在不同文档里会看起来对不上：16 Bank 模式强调 16 个独立 Bank；BG 模式强调 4 个 Bank Group；8 Bank 模式则把两个物理 Bank 合并，对外只有 8 个 Bank，但每个 Bank 的预取深度翻倍，所以一次访问要读 32n、512 bit。

模式选择不是随便改的。BG 模式面向 3200 Mbps 以上的高速场景，靠 Bank Group 之间的并行来掩盖 tCCD_L、tRRD 等限制；16 Bank 模式主要用于 3200 Mbps 及以下；8 Bank 模式全速率可用，但固定 BL32，适合需要一次搬更多数据、又不想处理 BG 模式 BL32 交织的场景。验证环境里如果 Bank 模式和 DUT 不一致，最典型的现象是地址别名：DUT 以为自己在访问 Bank 8，VIP 却把它映射到 Bank 0，读写数据看似随机出错。

8 Bank 模式还有一个容易忽略的细节：一次访问会同时激活 4 个 Bank，数据在内部以 512 bit 为单位取回，再在 DQ 上分 32 拍送出。BG 模式下的 BL32 则是两个 BL16 子突发，中间留一个间隔，并不是 32 拍连续不断。scoreboard 如果按“32 拍连续”去建模，就会在 BG 模式的 BL32 场景下错位。

x8 byte mode 又是另一套比例。它只使用 DQ[7:0]，一次访问只激活一个 Bank，页大小减半为 1 KB，行地址增加一位，容量不变但深度翻倍。byte mode 由 MR8 选择，CBT 期间也只有 DQ[7:0] 有效。做 x8 配置时，如果 VIP 还按 x16 的 256 bit/次去算地址，读写会整体偏移。

容量可以用一个统一的公式检查：

```text
容量 = 通道数 × Rank 数 × Bank 数 × 每 Bank 行数 × 每行列数 × 位宽
```

以 x16、BG 模式、每 Bank 8192 行、每行 64 列 × 128 bit 为例，一个通道的阵列是 16 × 8192 × 8192 bit = 1 Gb；如果封装里有两个独立通道，就是 2 Gb。实际 part number 还要把 Rank、位宽、x8/x16 和通道数一起算进去。很多“地址越界”或“高地址访问不到”的问题，最后都能追溯到这个公式里的某一项被重复计算或漏算。

从验证角度看，Bank 模式会影响四件事：地址译码、Burst 长度、页大小、时序参数。把这四项和 part number 对齐，后面的开行、读写和训练才有意义。

## 四、时序：验证工程师要抓住的几组参数

LPDDR5 的时序参数很多，但入门阶段可以先抓住下面几组。它们覆盖了大多数读写、刷新和低功耗场景。下表用 6400 Mbps、CK=800 MHz（tCK=1.25 ns）做一个示例，把 ns 和 CK 拍数放在一起看；不同 part number、温度档和 FSP 会不同，真实值务必查 JEDEC 表和厂商 timing 表。

| 参数 | 含义 | 6400 Mbps 示例 | 典型关注点 |
| --- | --- | --- | --- |
| tCK | CK 周期 | 1.25 ns | 速度等级、WCK/CK 比例 |
| tRCD | ACT 到 RD/WR | ≈18 ns ≈ 14~15 CK | Bank 打开后能否立刻访问 |
| tRP | PRE 到下一次 ACT | ≈18 ns ≈ 14~15 CK | Bank 关闭和重新打开 |
| tRAS | ACT 到 PRE 的最小时间 | ≈42 ns ≈ 34 CK | 行保持时间 |
| tRC | 同一 Bank 两次 ACT | ≈48 ns ≈ 38~39 CK | 行周期（约 tRAS+tRP） |
| tWR | 写数据结束到 PRE | ≈18 ns ≈ 14~15 CK | 写后关行 |
| tRTP | 读数据结束到 PRE | ≈7.5 ns ≈ 6 CK | 读后关行 |
| tRRD | 不同 Bank 的 ACT 间隔 | ≈3.75~10 ns | Bank 间激活（分 L/S） |
| tFAW | 四个激活窗口 | ≈30~40 ns | 多 Bank 连续激活 |
| tCCD | 列命令间隔 | 8 CK（BL16、4:1） | 连续读写（分 L/S） |
| tWTR | 写转到读 | ≈10 ns | 总线方向切换（分 L/S） |
| tRFC | 刷新周期 | ≈180~280 ns | 刷新对访问的影响 |
| tREFI | 刷新平均间隔 | ≈3.9 µs（高温减半） | 刷新插入频率 |
| tWCK2CK | WCK 与 CK 同步时间 | 随频点/模式变化 | 训练和低功耗退出 |
| tWCK2DQI/DQO | WCK 到 DQ 的输入/输出延迟 | 随训练结果变化 | 读写数据窗口 |

注意“ns → CK”不是简单相除：命令本身占几个 CK、tRCD 从 ACT-1 还是 ACT-2 起算、tCCD 用 L 还是 S，都会影响最终拍数。表里的拍数只是把 ns 换算成 CK 后的近似值，用来快速判断“这条命令大概要等多少拍”，不能直接写进 checker。

### 4.1 时钟、速率与延迟链

LPDDR5 的 CK 和 WCK 分工不同，算时序时不能把两者混在一起。数据率、WCK 频率和 CK 频率的关系是：

```text
数据率（Mbps/pin） = 2 × f_WCK
f_WCK = ratio × f_CK，ratio = 2 或 4
```

以 6400 Mbps 为例：WCK 为 3200 MHz，若 ratio=4:1，则 CK 为 800 MHz；以 3200 Mbps 为例：WCK 为 1600 MHz，若 ratio=2:1，CK 仍然是 800 MHz。也就是说，CK 频率不一定随数据率线性增长，真正翻倍的是 WCK。这也是 LPDDR5 能把命令时钟做得相对低、把数据时钟做高的原因。

| 数据率 | WCK | WCK:CK | CK | BL16 传输时间 |
| --- | --- | --- | --- | --- |
| 3200 Mbps | 1600 MHz | 2:1 | 800 MHz | 8 个 WCK 周期 = 5 ns = 4 CK |
| 6400 Mbps | 3200 MHz | 4:1 | 800 MHz | 8 个 WCK 周期 = 2.5 ns = 2 CK |

BL16 在 4:1 模式下只占 2 个 CK，在 2:1 模式下占 4 个 CK。这个差别会直接影响 tCCD、tBURST 和背靠背命令的排布。很多人用 2:1 的时序去套 4:1 的配置，仿真里就会看到“数据还没传完，下一个命令就来了”的假错。

读延迟和写延迟通常写成：

```text
RL = AL + CL
WL = AL + CWL
```

其中 AL 是附加延迟，CL/CWL 来自模式寄存器。LPDDR5 的 RL 还分为 set 0/1/2：byte mode、Read DBI/Data Copy、Read Link ECC、DVFSC 等特性会使能不同的 set；WL 分为 set A/set B，由 MR3 的对应位选择。也就是说，同一个 CL 寄存器值，在打开 DBI 或 ECC 后可能对应不同的实际延迟。验证时不要自己写死 `RL=36` 之类的常数，而应该从 VIP 的配置对象或 timing 表里取。

tRCD 也有版本差异。ACT 是 2 个 CK 的命令，LPDDR5X 在某些 MR8 模式下明确从 ACT-2 算到 RD/MW；LPDDR5 的 timing 表则可能按 ACT-1 或 ACT-2 定义。做检查时以 JEDEC 表和 VIP timing checker 为准，不要凭感觉减一拍，否则会把正常行为报成违例。

命令本身在 CA 上是 DDR 传输的：CS 在 CK 上升沿采样，CA[6:0] 在上升沿和下降沿都采样，一个 CK 周期能传 14 bit。DES/NOP、REF、PRE、PDE 等通常是 1 个 CK；ACT、RD、WR、MRW、MRR 等是 2 个 CK。看波形时先数 CS 和 CA 的周期数，再谈时序参数，能少走很多弯路。

| 命令 | CA 上的 CK 数 | CS 采样 | 常见误判 |
| --- | --- | --- | --- |
| DES / NOP | 1 CK | 上升沿 | 把 NOP 当成命令 |
| ACT | 2 CK | 第一个 CK 高、第二个低 | 只看到一个沿，漏掉 ACT-2 |
| RD / WR / MWR | 2 CK | 第一个 CK 高、第二个低 | 把 AP 位当成数据 |
| PREpb / PREab | 1 CK | 上升沿 | 和 AP 自动预充电混淆 |
| REFab / REFpb | 1 CK | 上升沿 | 刷新期间仍发列命令 |
| MRW / MRR | 2 CK | 第一个 CK 高、第二个低 | 回读值没等 tMRD |
| MPC | 1 或 2 CK | 视具体操作 | 把 MPC 当普通命令 |

这张表只解决“命令占几个 CK”，不解决“命令什么时候允许发”。后者要靠 Bank 状态机、刷新状态和训练状态一起判断，正是后面几节要展开的内容。

[![LPDDR5 命令在 CA 上的 2 CK 形态](/uploads/lpddr5/cmd-2ck.svg)](/uploads/lpddr5/cmd-2ck.svg)

图里把 CS 和 CA 放在同一个时间轴上：2 CK 命令（ACT、RD、WR、MRW、MRR）的 CS 只在第一个 CK 为高，第二个 CK 为低，但 CA 在第二个 CK 仍然有效；1 CK 命令（PRE、REF、DES）只占一个 CK。看波形时如果只按 CS 高电平去切命令，就会把 ACT-2 当成一条新命令，或者把 RD-2 的 CA 当成数据。

一个实用的检查顺序是：先数 CS 高电平的个数，确认命令边界；再看每个边界内 CA 在上升沿/下降沿的 14 bit；最后才用命令表译码。VIP 的 protocol analyzer 通常会直接标出命令名和参数，但自己会数一遍，能快速发现“VIP 和 DUT 对同一条命令的 CK 数理解不同”的问题。

以一次典型的“打开行、写、读、关闭行”为例：

1. 控制器发 ACT，选中某个 Bank 和 Row。VIP 检查 tRCD、tRRD、tFAW 等参数。
2. 经过 tRCD 后发 WR，按 WL 把数据放到 DQ 上，WCK 按写时序翻转。VIP 检查写数据、DMI/DBI、写 preamble/postamble。
3. 经过 tWTR 后发 RD，DRAM 按 RL 返回数据，同时驱动 RDQS。VIP 检查读数据、RDQS 与 DQ 的关系、读延迟。
4. 读写都完成后发 PRE。VIP 检查 tWR/tRTP 是否满足。
5. 如果期间插入刷新，VIP 检查 REF 与当前 Bank 状态是否冲突，以及刷新结束后的恢复时间。

这里有一个很重要的验证思路：不要只让 scoreboard 比较“最终读回的数据”，还要让 VIP 的 protocol checker 和 timing checker 去检查中间过程。很多 bug 的表现是“数据最终对了，但中间多等了一拍”或者“某个命令在非法状态下被接受了”。这些 bug 在纯数据比对里是看不出来的，但在真实硅片上可能导致性能下降、偶发失败，甚至在高低温下才暴露。

### 4.2 时序违例长什么样

时序违例不是抽象的数字，落到波形上就是“命令发早了”。下图把四类最常见的违例画在一起：tRCD 不足、tRP 不足、tWR/tRTP 不足、tFAW 超窗。红色是实际发生的“太早”，绿色虚线是合法位置。

[![LPDDR5 常见时序违例示意](/uploads/lpddr5/timing-violations.svg)](/uploads/lpddr5/timing-violations.svg)

看这类违例时，先确认三件事：

1. **起点是哪一拍。** tRCD 可能从 ACT-1 或 ACT-2 起算，tWR/tRTP 从数据 burst 结束起算，tFAW 是任意连续四个 ACT 的滑动窗口，不是固定分组。起点搞错，拍数就会整体差一截。
2. **用的是 L 还是 S。** BG 模式下同组和跨组的 tRRD、tCCD、tWTR 不同；Bank 模式配错时，checker 选错参数组，会把正常行为报成违例。
3. **这条命令是不是自动产生的。** RDAP/WRAP 的自动预充电、刷新管理触发的 RFM、控制器内部的 ODT 切换，都可能在波形上表现为“多了一条命令”。先分清显式命令和隐式动作，再去算间隔。

一个很常见的误判是“多等几拍就好了”。把间隔加大确实能让违例消失，但也可能把真正的调度 bug 掩盖掉：控制器本来应该在 tRCD 之后立刻发 RD，结果每次都多等 20 拍，功能对了、性能没了。验证时既要用最小合法间隔去压边界，也要用 coverage 记录实际间隔的分布，两者缺一不可。

### 4.3 用 SVA 把关键时序写成断言

VIP 的 timing checker 很全，但它报错时往往只给“某条命令违反了某个参数”。如果自己再写几条轻量断言，能把问题定位到“哪一拍、哪条命令、和谁比”。下面只列三条最常用的，信号名用解码后的命令脉冲，实际环境里换成 monitor 提供的即可。

```systemverilog
// 1) ACT 到 RD/WR 的 tRCD；TRCD_CK 从 timing 表或 VIP 配置取，不要写死
property p_trcd;
  @(posedge ck) disable iff (!rst_n)
  act_cmd |-> ##[TRCD_CK:$] (rd_cmd || wr_cmd);
endproperty

// 2) 2 CK 命令：第一个 CK CS 为高，第二个 CK CS 为低但 CA 仍有效
property p_2ck_shape;
  @(posedge ck) disable iff (!rst_n)
  (act_cmd || rd_cmd || wr_cmd || mrw_cmd) |=> !cs_n;
endproperty

// 3) REF 之后的 tRFC 窗口内不允许列命令/ACT/PRE
property p_ref_block;
  @(posedge ck) disable iff (!rst_n)
  ref_cmd |-> ##[1:TRFC_CK] !(rd_cmd || wr_cmd || act_cmd || pre_cmd);
endproperty
```

这三条不是要替代 VIP，而是用来做“第一现场”的定位：断言在哪个周期失败，就把波形窗口拉到那附近，再看 CA 上的命令和 Bank 状态。注意两点：第一，`act_cmd` 这类脉冲应该由 monitor 解码后给出，不要直接拿 CA 的某一位当命令；第二，`TRCD_CK`、`TRFC_CK` 要从当前 FSP/part number 的 timing 表取，切频后重新计算，不能写成常数。

如果断言和 VIP checker 同时报错，先信断言给出的周期，再用 VIP 的错误信息确认参数名；如果只有断言报错，可能是断言把 L/S 或 ACT-1/ACT-2 的起点搞错了。两种工具互相印证，比单独看任何一方都快。

## 五、开行、关行与 Bank 状态机

前面把 LPDDR5 当成“地址 + 数据”的接口来讲，是为了先建立整体印象。真正看波形时，一次访问并不是“给地址就返回数据”，而是先从 Idle 进入 Active，再发列命令，最后 Precharge 回到 Idle。开行（ACT）和关行（PRE）是 LPDDR5 读写的地基，很多协议错误和性能问题都出在这里。

[![LPDDR5 单 Bank 状态机：Idle、Activating、Active、Precharging 与 REF/Power-Down 的关系](/uploads/lpddr5/bank-state.svg)](/uploads/lpddr5/bank-state.svg)

图里把“命令状态”和“Bank 状态”分开画：ACT 之后 Bank 不是立刻可读，而要等 tRCD 进入 Active；RDAP/WRAP 这种带自动预充电的列命令，会在 burst 结束后自己进入 Precharging，不需要再补一条显式 PRE。刷新和掉电是另一条支路，它们会把 Bank 状态整体改变，退出后往往需要重新 ACT。看 VIP 报错时，先对照这张图确认“当时 Bank 应该在哪”，再去查具体时序。

### 5.1 ACT 到底做了什么

每个 Bank 内部是一张行、列组成的存储阵列。行地址选中的一整行（每个 Bank 通常是 1 KB，由 64 列 × 128 bit 组成）会被读入 Sense Amplifier，这个过程叫“激活”或“开行”。BG/16B 模式一次访问会同时激活 2 个 Bank，所以从接口看页大小是 2 KB；8B 模式一次激活 4 个 Bank，页大小是 4 KB。开行之后，Bank 进入 Active 状态，后续的 RD/WR 只需要给列地址，就能在已经打开的页里读写。直到发 PRE 把这一行写回阵列，Bank 才回到 Idle。

ACT 命令在 CA 上是 2 个 CK：第一个 CK 的 CS 为高，第二个 CK 的 CS 为低，CA[6:0] 在上升沿和下降沿共同拼出命令、Bank Group、Bank 和行地址。看波形时不要只盯着一个上升沿，否则很容易把 ACT-1 和 ACT-2 拆成两条命令。

开行之后，至少要等 tRCD 才能发 RD/WR；从 ACT 到 PRE 至少要等 tRAS；同一个 Bank 两次 ACT 之间至少要等 tRC；不同 Bank 的 ACT 之间要满足 tRRD；四个 ACT 还要满足 tFAW 窗口。以某个 6400 Mbps speed bin、CK=800 MHz 的配置为例，tRCD=18 ns 约等于 15 个 CK，tRP=18 ns 约等于 15 个 CK，tRAS=42 ns 约等于 34 个 CK，tRC 就是 tRAS+tRP 约 48 个 CK。具体数值一定要以 part number 的 timing 表为准，这里只是说明“ns 和 CK 拍数怎么换算”。

BG 模式下还要区分“同 Bank Group”和“不同 Bank Group”。同组 Bank 共享一部分内部资源，tRRD_L、tCCD_L 会比跨组更紧；跨组则可以更多地重叠。8 Bank 模式下 tRRD、tFAW 又会放宽或变大。VIP 的 timing checker 会按配置自动选择对应的一组参数，所以 Bank 模式配错时，时序检查也会跟着错。

### 5.2 行命中、行缺失与 Bank 冲突

同样是一次读，控制器看到的代价可能完全不同：

- 行命中（row hit）：要访问的 Bank 已经打开，而且行地址相同，直接发 RD/WR，只需要满足 tCCD。
- 行缺失（row miss）：Bank 打开的是另一行，必须先 PRE，等 tRP，再 ACT，等 tRCD，才能发列命令。
- Bank 冲突（bank conflict）：两次访问落在同一个 Bank 的不同行，本质就是一次行缺失；如果落在同一个 Bank Group 的不同 Bank，还要受同组时序限制。
- Bank 并行：访问不同 Bank Group，可以把 ACT、RD/WR 交错开，用并行掩盖单 Bank 的 tRCD/tRP。

用命令序列表示：

```text
同一行连续读：
  ACT(bg0,ba0,row0) → RD(col0) → RD(col1) → RD(col2) → PRE(bg0,ba0)

同一 Bank 换行：
  ACT(bg0,ba0,row0) → RD(col0) → PRE(bg0,ba0) → ACT(bg0,ba0,row1) → RD(col0)

不同 Bank 并行：
  ACT(bg0,ba0,row0) → ACT(bg1,ba0,row1) → RD(bg0,ba0,col0) → RD(bg1,ba0,col0)
```

[![LPDDR5 行命中、行缺失与 Bank 并行](/uploads/lpddr5/row-hit-miss.svg)](/uploads/lpddr5/row-hit-miss.svg)

这三种序列的“命令数”差不多，但代价完全不同：行命中只付一次 ACT 和一次 PRE；同一 Bank 换行要多一次 PRE+ACT，还要等 tRP+tRCD；跨 Bank 并行则可以把 tRCD/tRP 藏到另一个 Bank 的访问后面。性能问题往往不是数据错，而是行命中率低、同组冲突多，或者控制器把本该并行的访问排成了串行。

验证时建议把这三类序列都做成定向 case，并在 coverage 里分别记录 row hit、row miss、bank conflict、auto-precharge 和 tFAW 边界。只看“读回数据对不对”不够，还要看命令序列是否和预期策略一致。

第三组看起来只是把 ACT 提前，但它是否合法取决于 tRRD、tFAW 和 Bank Group 关系；第二组看起来多了一次 PRE+ACT，但在随机访问下往往不可避免。验证时要主动构造这三种模式，而不是只跑“同一行顺序读”。

开行策略也会影响验证重点。Open-page 策略倾向于保持行打开，适合连续访问；Close-page 策略每次访问后自动预充电，适合随机访问。控制器可以在 RD/WR 命令里带 AP（Auto-Precharge）位，用 RDAP/WRAP 代替“RD/WR + PRE”。AP 位在 CA 上的位置随命令格式变化，VIP 会解析；scoreboard 则要能区分“显式 PRE”和“自动预充电”，否则 Bank 状态会提前被清掉。

### 5.3 PRE 与关行时序

PRE 分单 Bank 预充电（PREpb）和全 Bank 预充电（PREab）。单 Bank 只关闭指定 BG/BA，全 Bank 会把所有 Bank 都关掉，通常用在初始化、掉电前或模式切换前。PRE 本身是 1 个 CK 的命令，但从 PRE 到下一次 ACT 要等 tRP。

关行不是“想关就关”。如果前面是写操作，要等写数据真正结束，再满足 tWR 才能 PRE；如果前面是读操作，要满足 tRTP；如果 Bank 还处在刷新、Power-Down 或训练状态，PRE 可能根本不允许。常见的违例是：

- 写数据 burst 还没结束就发 PRE，tWR 不够。
- 读命令刚发完就 PRE，tRTP 不够。
- 对已经 Idle 的 Bank 发 PRE，协议上可能是 NOP 或非法，取决于具体命令。
- 在 All-Bank Refresh 期间对某个 Bank 发 PRE，和刷新状态冲突。
- 自动预充电的 RDAP/WRAP 之后又补了一条显式 PRE，造成重复关行。

在 VIP 里，这些通常会以 protocol violation 或 timing violation 的形式报出来。看到 PRE 相关的错误，先确认“这条 PRE 是控制器主动发的，还是 AP 自动产生的”，再看它和前一条 RD/WR 的间隔，不要一上来就怀疑 VIP 模型。

### 5.4 用 monitor 和 scoreboard 跟踪 Bank 状态

如果 DUT 是内存控制器，ACT/PRE 由 DUT 发出，VIP 作为 DRAM 模型被动响应。这时测试用例的激励在 DUT 侧（AXI、DFI 或寄存器），VIP 侧最重要的是“看清命令”。一个简单的 Bank tracker 可以挂在 VIP monitor 的 analysis port 上：

```systemverilog
class lpddr5_bank_tracker extends uvm_subscriber #(svt_lpddr_transaction);
  `uvm_component_utils(lpddr5_bank_tracker)

  bit          active  [4][4];
  int unsigned last_row[4][4];
  int unsigned act_cnt, pre_cnt, hit_cnt, miss_cnt;

  function new(string name, uvm_component parent);
    super.new(name, parent);
  endfunction

  function void write(svt_lpddr_transaction tr);
    int bg = tr.bank_group;
    int ba = tr.bank;

    case (tr.cmd)
      svt_lpddr_transaction::ACT: begin
        if (active[bg][ba])
          `uvm_error("BANK", $sformatf("ACT on active bank bg=%0d ba=%0d", bg, ba))
        active[bg][ba]   = 1'b1;
        last_row[bg][ba] = tr.row;
        act_cnt++;
      end

      svt_lpddr_transaction::PRE: begin
        if (!active[bg][ba])
          `uvm_warning("BANK", "PRE on idle bank")
        active[bg][ba] = 1'b0;
        pre_cnt++;
      end

      svt_lpddr_transaction::RD,
      svt_lpddr_transaction::WR: begin
        if (!active[bg][ba])
          `uvm_error("BANK", "column command on idle bank")
        if (tr.row == last_row[bg][ba]) hit_cnt++;
        else                            miss_cnt++;
      end

      default: ;
    endcase
  endfunction
endclass
```

这段代码是示意，`svt_lpddr_transaction` 的字段名和枚举在不同 VIP 版本里可能不同，实际使用时以 class reference 为准。它的价值不在于“再写一个 scoreboard”，而在于把 Bank 状态显式记录下来：当 scoreboard 报数据错时，你可以马上回答“这个地址当时 Bank 是开的吗、行号对不对、是不是被 PRE 提前关了”。

除了 Bank tracker，还建议加两类检查：

1. 地址一致性检查：monitor 解析出的 BG/BA/row/col 是否和 DUT 侧期望的地址映射一致。特别是 x8、8 Bank、多 Rank 配置，地址位拼接很容易错。
2. 时序检查：ACT→RD/WR 的间隔是否 ≥ tRCD，PRE→ACT 是否 ≥ tRP，同 Bank 两次 ACT 是否 ≥ tRC，四个 ACT 是否落在 tFAW 窗口内。VIP 通常自带这些 checker，自己再写一套只用于“关键场景兜底”，不要重复实现全部协议。

如果要做断言，建议从“状态合法性”入手，而不是一上来写复杂的时序窗口。例如：

```systemverilog
// 示意：列命令只能发给已经激活的 Bank
property p_col_requires_active;
  @(posedge lpddr5_vif.CK_t)
  col_cmd_valid |-> bank_active[bg][ba];
endproperty

// 示意：PRE 不能落在写数据 burst 内
property p_no_pre_during_write_data;
  @(posedge lpddr5_vif.CK_t)
  pre_cmd_valid |-> !write_data_active;
endproperty
```

真正的 tRCD/tRP 检查需要把命令时间戳和 timing 参数关联起来，直接用 VIP 的 checker 更可靠。自写断言适合检查“VIP 不一定知道的 DUT 内部状态”，比如控制器是否在某个队列非空时错误地关了行。

### 5.5 开行/关行相关测试用例

把上面的内容整理成用例，至少覆盖下面这些：

- 同一行连续读写 2、4、8、16 次，检查 row hit 计数和 tCCD。
- 同一 Bank 换行，检查 PRE→ACT→RD 的 tRP/tRCD。
- 同一 Bank Group 的不同 Bank 交替访问，检查 tRRD_L、tCCD_L。
- 不同 Bank Group 交替访问，检查跨组并行是否按预期发生。
- 对 16 个 Bank 逐个开行、读写、关行，检查地址映射和 Bank 状态。
- 四个 Bank 连续 ACT，检查 tFAW；再插入第五个 ACT，确认不会提前。
- 使用 RDAP/WRAP 自动预充电，检查 AP 位和后续 ACT 的间隔。
- 在刷新前后访问同一 Bank，检查刷新是否把行状态正确处理。
- 在 Power-Down/Self-Refresh 退出后立刻读写，检查是否需要重新 ACT。
- 8 Bank 模式下 BL32 的 4 Bank 并行访问，检查 512 bit 数据拼接。
- x8 byte mode 下的单 Bank 访问和地址深度。
- 多 Rank 切换时 CS 与 Bank 状态是否隔离。
- 行边界、列边界、页边界附近的连续访问。
- 长时间随机流量叠加周期刷新，检查是否出现 Bank 饥饿或状态泄漏。

这些用例不需要都写成独立的 test，可以做成一个带约束的随机序列，再加几个定向 case 打边界。关键是在 coverage 里记录“row hit / row miss / bank conflict / auto-precharge / tFAW 边界”这些 bin，否则跑了很多随机流量，却不知道有没有真正覆盖到开行路径。

## 六、读操作与写操作的全流程

开行只是把门打开，真正搬数据靠 RD/WR。LPDDR5 的读和写都涉及两套时钟：CK 负责命令，WCK 负责数据；读方向还有 DRAM 返回的 RDQS，写方向 DMI 可能承担 Mask、DBI 或 Link ECC。下面按“命令→延迟→数据→结束”的顺序拆开。

### 6.1 读操作：从 RD 到 RDQS/DQ

一次读操作的完整链路大致是：

1. 如果 WCK 当前是停止的，先发 CAS 命令并置 WS_RD，让 DRAM 知道接下来要读，WCK 开始启动并与 CK 建立同步。
2. 等待 tWCKENL_RD、tWCKPRE_Static、tWCKPRE_Toggle_RD 等时间，WCK 进入稳定翻转。
3. 发 RD 命令，给出 Bank、列地址和 AP 位。RD 是 2 个 CK 的命令。
4. 经过 RL 个时钟，DRAM 开始驱动 RDQS 和 DQ，先给出读前导（tRPRE），再连续输出 BL16 或 BL32 个数据拍。
5. 数据结束后给出读后导（tRPST），WCK 可以继续翻转，也可以按配置停止。
6. 如果带 AP，DRAM 在 burst 结束后自动预充电；否则 Bank 保持打开，等待下一条 RD/WR 或显式 PRE。

用波形表示：

```text
CK      _/‾\_/‾\_/‾\_/‾\_/‾\_/‾\_
CA      [WS_RD] [RD-1][RD-2]
WCK     ______/‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾\______
RDQS    ______________/‾\__/‾\__/‾\______
DQ      ________________[D0 ][D1 ]...[D15]
                         |<-- tWCK2DQO -->|
```

图中 RDQS 和 DQ 的相对关系是读训练的核心：RDQS 由 DRAM 基于 WCK 产生，DQ 也由 DRAM 发出，两者之间的 skew 要满足 tDQSQ；第一个有效 WCK 到第一个有效 DQ 之间要满足 tWCK2DQO。控制器侧的 PHY 需要把 RDQS 的采样沿对齐到 DQ 眼图中心，这就是后面要讲的 read gate/read DQ training。

读延迟 RL 不是固定值。打开 Read DBI、Read Data Copy、Read Link ECC、DVFSC 或 byte mode 时，RL 可能切换到 set 1 或 set 2；DVFSC 还会影响 tRCD、tWR、tWTR 等参数。验证时如果 VIP 配置和 DUT 的 MR 设置不一致，就会出现“命令发了但数据晚了几拍”的假错。

读方向还有几个容易混淆的点：

- DBI：DRAM 可以根据数据翻转情况拉高 DMI，表示该字节的数据被按位取反。scoreboard 应该在 transaction 层比较逻辑数据，而不是直接比较 DQ 引脚。
- Link ECC：读方向的链路 ECC 可能使用 DMI 或 RDQS_t 承载 parity，具体取决于 MR 配置。打开 ECC 后，DQ 上看到的不只是数据，scoreboard 不能把 parity 当数据。
- RDQS 模式：普通模式、RDQS toggle、Enhanced RDQS 的前导/后导行为不同，PHY 的 gate 窗口也不同。验证低功耗退出或频率切换后的第一次读时，尤其要检查 RDQS 是否按配置恢复。
- BL32：BG 模式的 BL32 可能是两个 BL16 子突发，中间有间隔；8 Bank 模式的 BL32 则是 4 Bank 并行的连续 32 拍。两者在 DQ 上的形态不同，scoreboard 的 burst 建模要分开。

### 6.2 写操作：从 WR 到 DQ/DMI

写操作的链路与读相反：

1. 如果 WCK 停止，先发 CAS 并置 WS_WR，启动 WCK 并完成同步。
2. 发 WR 或 MWR 命令，给出 Bank、列地址、AP 位和 Mask 信息。
3. 经过 WL 个时钟，控制器开始驱动 WCK、DQ 和 DMI，先给写前导，再连续送出 BL16/BL32 个数据拍。
4. 数据结束后给写后导，控制器释放 DQ/DMI；DRAM 在内部完成写入。
5. 如果是 MWR，DMI 作为 Data Mask，按字节屏蔽写入；如果是普通 WR，DMI 可能作为 Write DBI 或 Link ECC parity。
6. 写完成后要满足 tWR 才能 PRE，写转到读还要满足 tWTR。

波形示意：

```text
CK      _/‾\_/‾\_/‾\_/‾\_/‾\_/‾\_
CA      [WS_WR] [WR-1][WR-2]
WCK     ______/‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾\______
DQ      ______________[D0 ][D1 ]...[D15]
DMI     ______________[M0 ][M1 ]...[M15]
                        |<---- WL ---->|
```

写延迟 WL 分为 set A/set B，由 MR3 的对应位选择。byte mode、Write DBI、Data Copy、Link ECC 对 WL 的影响和读方向不完全对称：有的特性只影响 RL，不影响 WL；有的会同时改变 tWR/tWTR。做 timing 检查时，不能把读方向的 set 选择直接套到写方向。

写方向的关键检查包括：

- WL 是否准确：WR 命令到第一个数据拍的间隔是否符合配置。
- 写前导/后导：WCK 和 DQ 的启动、结束顺序是否正确，DMI 是否在正确的拍上有效。
- Mask：MWR 的 DMI 是否只屏蔽目标字节，未屏蔽字节是否保持原值。
- DBI：打开 Write DBI 时，控制器是否按字节正确翻转数据，DRAM 是否能还原。
- Link ECC：打开 Write Link ECC 时，RDQS_t 可能作为 parity 引脚，不能再按普通 RDQS 检查。
- ODT：写期间 DRAM 的 DQ ODT 是否打开，写结束后是否按 NT-ODT 规则切换。
- tWR/tWTR：写数据结束后到 PRE、到下一次 RD 的间隔是否足够。

一个常见误区是把“写命令发出去了”当成“写完成了”。实际上 WR 命令只表示列地址和写请求被接收，数据要等 WL 之后才上线，DRAM 内部写入还要时间。如果测试在 WR 之后立刻读同一地址，读到的可能是旧数据；这不是 DRAM 错，而是没有满足 tWTR 或没有等写完成。正确的做法是让控制器保证顺序，或者在 scoreboard 里按“写完成”事件更新期望内存，而不是按 WR 命令的时间更新。

### 6.3 读写切换、背靠背与总线周转

读和写共用 DQ 总线，方向切换需要时间。LPDDR5 里常见的限制有：

- tCCD_L：同一 Bank Group 内连续列命令的最小间隔。
- tCCD_S：不同 Bank Group 之间连续列命令的最小间隔。
- tWTR：写转到读的间隔，通常分 tWTR_L/tWTR_S。
- tRTW：读转到写的间隔（有些文档不单独列出，用总线周转和控制器策略描述）。
- tBURST/tBURST_MIN/tBURST_MAX：BL16/BL32 的 burst 长度和间隔约束。
- ODT/NT-ODT：读写切换和 Rank 切换时，终端电阻的打开/关闭时序。

[![LPDDR5 读写方向切换与 ODT](/uploads/lpddr5/rw-turnaround.svg)](/uploads/lpddr5/rw-turnaround.svg)

图中 WR→RD→WR 的方向切换画在同一根 DQ 上：写 burst 结束后要等 tWTR 才能发 RD，读 burst 结束、RDQS 后导和 DQ 释放后要等 tRTW 才能发下一次 WR。ODT 不是一直打开就好：写期间目标 Rank 的 ODT 要打开，读期间要按 NT-ODT 规则切换，切错时间会把总线拉低。

背靠背读通常最容易：只要 tCCD 满足，数据可以连续输出。背靠背写的难点在写缓冲和 ODT。写转读最容易被忽视：控制器可能为了性能提前发 RD，但 DRAM 还在接收写数据，或者总线还没从写方向切回来，结果读回旧数据或总线冲突。读转写则要处理 RDQS 后导和 DQ 释放。

[![LPDDR5 多 Rank 读写与 ODT 冲突](/uploads/lpddr5/multirank-odt.svg)](/uploads/lpddr5/multirank-odt.svg)

多 Rank 场景把这个问题放大：Rank0 写、Rank1 读时，Rank0 的写 ODT 必须关闭，否则两个驱动器同时驱动 DQ；有些系统会用 NT-ODT 给非目标 Rank 做端接，但打开时机同样要满足 tODTon/tODToff。波形上如果看到 DQ 幅度被拉低、眼图闭合，或者读数据在 Rank 切换附近随机出错，先查 ODT 和 CS，不要先怀疑 DRAM 单元。

验证时建议单独做一组“方向切换”用例：

- 同一 Bank、同一行，WR→RD、RD→WR 交替，间隔从最小合法值逐步加大。
- 不同 Bank Group 的 WR→RD，检查跨组是否允许更小的间隔。
- 连续 WR 后插入一个 RD，检查写缓冲是否排空。
- 连续 RD 后插入一个 WR，检查 RDQS 后导和 DQ 方向切换。
- 多 Rank 下 Rank0 写、Rank1 读，检查 CS、ODT 和 NT-ODT。
- 在切换点附近插入刷新或低功耗请求，检查仲裁和恢复。

这些场景在纯功能测试里很容易被“多等几拍”掩盖。建议在 coverage 里记录实际的方向切换间隔，并和 timing 参数比较，看看有没有长期停留在“最小合法值 + 很大余量”的情况。余量过大虽然不是 bug，但可能说明控制器调度保守，性能没有收敛。

### 6.4 数据完整性：scoreboard 应该在哪一层比较

LPDDR5 的 DQ 上可能同时存在数据、DBI 翻转、Mask、Link ECC parity，甚至训练图案。scoreboard 如果直接比较引脚，打开任何一个特性都会误判。推荐分三层：

1. 事务层：VIP monitor 解析出的读/写事务，包含逻辑地址、长度、数据、mask、DBI/ECC 状态。scoreboard 在这一层比较逻辑数据。
2. 后门层：通过 VIP 的 backdoor 读取 DRAM 内存阵列，和期望内存比较。适合测试结束时的全量 dump，或者调试时定位“是没写进去，还是读出来错了”。
3. 引脚层：只在协议/时序检查、PHY 训练和信号完整性测试中使用。引脚层看到的是物理波形，不适合做大规模数据比对。

[![LPDDR5 数据在总线上的变换：DBI、Mask 与 Link ECC](/uploads/lpddr5/data-transform.svg)](/uploads/lpddr5/data-transform.svg)

这张图想说明的是“逻辑数据”和“引脚数据”不是一回事：打开 DBI 后，DQ 可能按字节翻转；打开 Mask 后，DMI 会告诉 DRAM 哪些字节不写；打开 Link ECC 后，RDQS_t 可能变成 parity 引脚。scoreboard 如果在引脚层直接比较，就会把正常变换报成数据错。

一个实用的分层原则是：事务层比较逻辑数据，后门层比较存储阵列，引脚层只做协议、时序和信号完整性检查。三层各自有明确的职责，出现不一致时才能快速判断是“没写进去”“读出来错了”还是“总线变换没还原”。

一个可用的 scoreboard 结构是“期望内存 + 未完成事务队列”：

```systemverilog
class lpddr5_scoreboard extends uvm_scoreboard;
  `uvm_component_utils(lpddr5_scoreboard)

  bit [127:0] mem[int];                 // 以 128 bit 为粒度的期望内存
  uvm_analysis_imp #(svt_lpddr_transaction, lpddr5_scoreboard) imp;

  function void write(svt_lpddr_transaction tr);
    bit [127:0] exp;

    if (tr.cmd == svt_lpddr_transaction::WR) begin
      foreach (tr.data[i]) begin
        if (tr.mask[i]) continue;        // 被 mask 的字节保持原值
        mem[tr.addr + i] = tr.data[i];
      end
    end
    else if (tr.cmd == svt_lpddr_transaction::RD) begin
      foreach (tr.data[i]) begin
        exp = mem.exists(tr.addr + i) ? mem[tr.addr + i] : 'x;
        if (tr.data[i] !== exp)
          `uvm_error("SCB", $sformatf("read mismatch @%0h exp=%0h got=%0h",
                                      tr.addr + i, exp, tr.data[i]))
      end
    end
  endfunction
endclass
```

同样，字段名要按实际 VIP 调整。这里想强调的是三件事：

- 写事务要处理 mask，不能把所有字节都当成有效数据。
- 读事务遇到未初始化地址时，要么提前后门初始化，要么允许 X 并单独检查，不能直接用 0 当期望值。
- DBI/ECC 应该在事务层已经被 VIP 还原成逻辑数据；如果 VIP 没有还原，scoreboard 要自己按 MR 配置解码，否则会把正常翻转报成错误。

初始化内存时，建议用后门写一个固定 pattern（全 0、全 1、0x5A5A、0xA5A5、递增图案），再跑前门读写。这样既能避免 X 传播，又能在出错时快速判断是“位错”“字节错”“地址错”还是“Bank 错”。测试结束后用后门 dump 和期望内存做一次全量比较，可以抓出那些“读的时候没报错，但实际写坏了”的问题。

### 6.5 在 SVT VIP 环境里组织读写测试

SVT LPDDR VIP 作为 DRAM 模型时，读写激励主要来自 DUT 侧。一个典型的读写 test 流程是：

1. 等待复位释放，让 VIP 完成初始化/训练（或按配置 bypass）。
2. 配置 DUT 的时钟、频率、MR、地址映射和 ODT。
3. 通过 DUT 的 AXI/DFI 接口发起写，记录期望数据。
4. 发起读，和在 scoreboard 里维护的期望内存比较。
5. 在读写之间插入刷新、低功耗、方向切换和随机延迟。
6. 结束后后门 dump，做全量比较，并检查 coverage。

DUT 侧的 sequence 可以写成普通的 AXI/UVM sequence，不需要直接操作 VIP 的 DRAM 命令：

```systemverilog
class lpddr5_rw_smoke_seq extends uvm_sequence #(axi_transaction);
  `uvm_object_utils(lpddr5_rw_smoke_seq)

  task body();
    `uvm_do_with(req, { write == 1; addr == 32'h0000_1000; })
    `uvm_do_with(req, { write == 1; addr == 32'h0000_2000; })
    `uvm_do_with(req, { write == 0; addr == 32'h0000_1000; })
    `uvm_do_with(req, { write == 0; addr == 32'h0000_2000; })
  endtask
endclass
```

如果 DUT 是 PHY，VIP 可能作为控制器侧激励，或者需要 DFI VIP 配合；如果 DUT 是内存控制器，VIP 就是 DRAM 侧响应。拓扑不同，sequence 的归属也不同。不要为了“用上 VIP 的 sequence”而强行让 VIP 发 DRAM 命令，先确认你的 DUT 站在哪一侧。

VIP monitor 的 transaction 可以接到 scoreboard、coverage 和 protocol analyzer。调试时建议打开 VIP 的命令日志，把 ACT/PRE/RD/WR 的 BG/BA/row/col 打出来，再和 DUT 侧 AXI 地址做对照。很多“数据错”最后都能定位成“地址映射错”或“Bank 模式错”，而不是 VIP 的 memory model 错。

### 6.6 读写测试清单

- 单地址写后读，覆盖所有 Bank、所有 Byte Lane。
- 连续 BL16/BL32 读写，覆盖 4:1 和 2:1 两种 WCK:CK 比例。
- 同一行连续读、连续写、读写交替。
- 同一 Bank 换行、同一 Bank Group 换 Bank、跨 Bank Group。
- 行边界、列边界、页边界、Rank 边界。
- 写 mask 的每个字节组合，读回未屏蔽字节保持不变。
- DBI 打开/关闭，读回逻辑数据一致。
- Link ECC 打开/关闭，单比特/多比特错误注入后的行为。
- Write-X、Data Copy、Read Data Copy 等特殊功能。
- 读转写、写转读的最小间隔和边界间隔。
- 刷新插入、Power-Down 退出、Self-Refresh 退出后的第一次读写。
- 多 Rank 切换、CS 时序、NT-ODT。
- 训练完成后的第一次读写，以及频率切换后的第一次读写。
- 后门初始化 + 前门全量读写 + 后门 dump 的三方一致性。

## 七、初始化、训练与读写窗口校准

LPDDR5 的上电初始化是验证中最容易“看起来跑通、实际上没跑对”的部分。原因很简单：功能读写可以靠 bypass 初始化快速跑起来，但真实芯片在高频下能不能稳定工作，取决于 CA、WCK、DQ、RDQS 的相位和电压窗口有没有训练到位。训练不是“上电跑一次就永远有效”，频率切换、电压切换、退出深睡眠、温度变化都可能需要重新建立这些窗口。

### 7.1 训练总览：先做什么，后做什么

不同控制器和 PHY 的训练顺序不完全一样，但大体遵循“先命令、再时钟、再数据、最后补偿”的顺序：

| 阶段 | 目的 | 关键寄存器/命令 | 失败时的典型现象 |
| --- | --- | --- | --- |
| ZQ 校准 | 校准输出阻抗和 ODT | ZQC/MPC、MR | 信号幅值不对、眼图差 |
| CBT | 校准 CA/CS 的采样窗口和 Vref(CA) | MR13、MR16、MRW | 命令错、MR 读写不稳定 |
| WCK2CK leveling | 对齐 WCK 与 CK | MR18 OP[6]、CAS | 第一次读写就错、WCK 相位偏 |
| DCA/DCM | 校准 WCK 占空比 | MR26（DCM）、DCA 寄存器随器件 | RDQS 质量差、读写窗口偏移 |
| Read gate | 确定 PHY 何时开始采样 RDQS | MR46、MR10 | 读数据前几拍丢失 |
| Read DQ | 校准每 bit 的读延迟和 Vref(DQ) | MR20、MR31~MR34、RDC | 读眼图不居中、偶发位错 |
| WCK-DQ/Write DQ | 校准 WCK 与 DQ 的写时序 | WFF/RFF、MR | 写数据偶发错、边界失败 |
| RDQS/parity | Link ECC 下校准 RDQS_t | MR46 OP[2]、MR26 OP[7] | 写 ECC 场景下 parity 错 |
| Rx offset | 校准 DRAM 接收端 offset | MR15 OP[7] | 高温/低压下写余量不足 |
| FSP/DVFS | 每个频点单独训练并保存 | MR16、FSP 寄存器 | 切频后第一次读写失败 |

这张表建议直接改成验证计划的骨架。每完成一个阶段，都要有“成功后可读写”“超时/失败可恢复”“训练过程中插入干扰”的用例，而不是只跑一条“初始化完成”的日志。

[![LPDDR5 上电初始化与训练流程：ZQ、CBT、WCK2CK、DCA/DCM、Read gate、Read/Write DQ、RDQS/parity](/uploads/lpddr5/power-on-training-flow.svg)](/uploads/lpddr5/power-on-training-flow.svg)

上图是“典型顺序”，不是 JEDEC 强制的唯一顺序。实际控制器可能把 DCA 放到 WCK2CK leveling 之前，也可能在 Read DQ 之后才做 RDQS/parity；但无论顺序怎么变，每个阶段都要满足“训练前状态正确、训练中命令合法、训练后参数保存到对应 FSP”这三条。图右侧的失败处理尤其重要：训练超时不能静默当成通过，否则高速下的边界问题会留到硅后才暴露。

### 7.2 ZQ 校准与模式寄存器基线

ZQ 校准决定 DRAM 的输出阻抗和终端电阻。LPDDR5 除了上电时的 ZQ 校准，还支持后台校准和周期性校准。验证时要确认：

- ZQC/MPC 命令的发出时机和 tZQ 等待时间。
- 校准后 ODT、驱动强度相关的 MR 是否按预期更新。
- 后台校准会不会和正常读写、刷新冲突。
- 多 Rank、多通道时，每个 die 的 ZQ 是否独立校准。

在 ZQ 之后、CBT 之前，控制器通常会写一大批模式寄存器：读/写延迟、preamble/postamble、ODT、DBI、Link ECC、刷新速率、Bank 模式、x8/x16、FSP 等。验证环境里不要只检查“MRW 发出去了”，还要用 MRR 回读关键寄存器，确认 VIP 和 DUT 对同一组配置的理解一致。特别是 MR3（Bank 模式、WL set）、MR8（SDRAM 类型、x8/x16 相关）、MR13/MR16（CBT）、MR18（WCK:CK 比例、WCK2CK leveling）、MR26（DCM 结果、RDQS 训练）这些寄存器，一旦有一边写错，后面的训练和读写都会跟着错。

### 7.3 CBT：命令总线训练

CBT 的目标是让 DRAM 在高速下正确采样 CA/CS。LPDDR5 的 CA 是 DDR 传输，一个 CK 周期有 14 bit，频率上去以后，板级走线、封装、PVT 造成的偏移会直接吃掉采样窗口。CBT 通过调整 CA 延迟和 Vref(CA)，把采样点移到眼图中心。

LPDDR5 的 CBT 有两个模式，由 MR13 OP[6] 选择；MR16 OP[5:4] 用来按 FSP 频点使能 CBT。两个模式都用 DQ[7] 作为“开始/结束”的握手信号，用 DQ[6:0] 回传训练结果：

- Mode 1：主要训练 CA 延迟。控制器拉高 DQ[7]，DRAM 切换到目标 FSP 并开始用 WCK 采样；控制器通过 DQ[6:0] 读回结果、调整延迟，直到窗口稳定；拉低 DQ[7] 结束，再发 MRW 保存 FSP 配置。Mode 1 下调 Vref(CA) 通常需要退出再重新进入，或者配合 Mode 2。
- Mode 2：在训练延迟的同时训练 Vref(CA)。DRAM 用 DMI[0] 的上升沿采样 DQ[6:0] 并更新 Vref，因此不需要为了调 Vref 反复退出训练。DMI 的方向和时序要特别注意，别把它当成普通数据线。

一个简化的 CBT 序列如下：

```text
1. 配置 MR16，使能目标 FSP 的写入和 CBT
2. 发 MRW 进入 CBT（MR13 OP[6] 选择 Mode 1/2）
3. 控制器驱动 DQ[7]=1，切换 FSP，等待频率稳定
4. 通过 DQ[6:0] 交互延迟/Vref 训练值，迭代到 pass
5. 控制器驱动 DQ[7]=0，结束训练，切回原频率
6. 发 MRW 保存 FSP 配置，退出 CBT
7. 切到目标 FSP，进行下一频点训练或正常读写
```

如果开了 DVFS，CBT 期间还可能涉及 VDDQ 从 0.5 V 降到 0.3 V、VRCG 切到高电流模式等操作。验证时要把“电压切换完成”和“CBT 开始”的先后顺序检查清楚，否则会出现“训练图案对了，但电压还没稳定”的假通过。

CBT 的验证重点不是“训练能不能过”，而是“训练序列和状态机对不对”：

- DQ[7] 的拉高/拉低是否在正确的 FSP 和 WCK 状态下发生。
- DQ[6:0] 的训练图案是否按 MR 配置更新，Mode 2 下 DMI[0] 是否按预期采样。
- 训练超时后，控制器是否能退出 CBT、恢复原 FSP，并报告错误。
- 训练过程中插入刷新、低功耗请求或 MRR，是否被正确拒绝或延迟。
- 多 Rank 时，CBT 是否逐个 Rank 进行，CS 是否只选中目标 Rank。
- 切换 FSP 后，MR16/MR13 的配置是否保存，下一次训练是否能复用。

### 7.4 WCK2CK leveling：把数据时钟对齐到命令时钟

CBT 解决 CA 的采样，WCK2CK leveling 解决 WCK 和 CK 的相位关系。LPDDR5 的 WCK 在空闲时可以停止，读写前需要重新启动；WCK 与 CK 的相位如果不确定，DRAM 就不知道写数据该在哪个 WCK 边沿采样、读数据该在哪个时刻返回。WCK2CK leveling 本质上就是 LPDDR5 的“写均衡”，只是把 LPDDR4 的 DQS 换成了 WCK。

它由 MR18 OP[6] 使能。进入 leveling 模式后，WCK:CK 固定为 2:1，控制器先驱动 WCK_t 为低、WCK_c 为高，等待 tWLMRD，然后让 WCK 翻转 tWCKTGGL（约 7.5 个周期）。DRAM 用 CK 采样 WCK，判断 WCK 是早于还是晚于 CK，并通过 DQ 返回低/高电平。控制器根据返回值增加或减少 WCK 延迟，重复上述过程，直到延迟稳定，最后把 MR18 OP[6] 清 0 退出。

验证时要关注：

- 进入 leveling 前，WCK 是否处于规定的静态电平（t 为低、c 为高）。
- tWLMRD 是否足够，控制器是否在 DRAM 准备好之前就开始翻转 WCK。
- WCK 翻转的周期数、停止位置和 DQ 反馈采样点是否正确。
- 延迟调整的方向是否和 DQ 反馈一致，会不会出现“越调越远”的死循环。
- 退出 leveling 后，WCK 是否按配置继续翻转或停止，下一次读写前是否重新同步。
- DCA 调整占空比之后，是否重新做了一次 WCK2CK leveling。

WCK2CK 的错误经常表现为“第一次读写错、后面正常”或者“换频后第一次读错”。如果 VIP 配置成 WCK always on，这类问题会被掩盖；如果 VIP 配置成 WCK 停止模式，测试序列又没等同步完成就发读写，VIP 会报协议错误。看到这类错误，先检查训练序列，再怀疑模型。

### 7.5 DCA/DCM：WCK 占空比校准

高速下 WCK 的占空比会发生偏移，而 RDQS 是由 WCK 分频产生的，DQ 的发射和采样也都依赖 WCK 的边沿。占空比一偏，读眼图和写窗口都会跟着偏。LPDDR5 在 DRAM 端提供了 DCA（Duty Cycle Adjuster）和 DCM（Duty Cycle Monitor）：DCM 负责测量 WCK 的占空比，DCA 负责调整。

典型流程是：

1. 把 FSP 切到最高频，等待 WCK 稳定翻转。
2. 发 MRW 启动 DCM，等待 tDCMM 让 DRAM 完成测量。
3. 通过 MR26 OP[1]（DCM Flip）读取测量结果，必要时多次翻转取最新值；DCA 的调整寄存器随器件版本不同（部分器件用 MR30），以手册为准。
4. 根据结果调整 DCA，再次测量，直到占空比落在目标范围。
5. 调整完成后重新做一次 WCK2CK leveling，因为 DCA 会改变 WCK 的延迟。

验证 DCA/DCM 时，VIP 需要能模拟 WCK 的占空比偏移，或者至少能检查 MR26 的读写序列和等待时间。覆盖点可以包括：不同频点、不同占空比偏移、DCM 结果翻转、DCA 调整到边界、调整后不重新 leveling 的错误场景。

### 7.6 Read gate 与 RDQS 训练

读操作里，DRAM 返回 RDQS 和 DQ，PHY 需要在正确的时刻打开采样窗口。开早了会采到前导，开晚了会丢前几拍。Read gate training 就是确定“从 RD 命令发出后，等多久开始采样”的过程。

LPDDR5 提供了几种 RDQS 模式来辅助 gate training：

- RDQS toggle mode：通过 MR46 OP[1] 使能，让 RDQS 在训练期间保持翻转，便于 PHY 找到稳定的边沿。
- Enhanced RDQS mode：通过 MR46 OP[0] 使能，DRAM 在 tERQE 后把 RDQS_t 驱动为低、RDQS_c 驱动为高，并保持低阻；训练结束后通过 MRW 关闭，等待 tERQX 恢复高阻。
- 普通读模式：RDQS 只在读 burst 前后按 MR10 的 preamble/postamble 配置翻转。

进入 Enhanced RDQS 前通常要先发 CAS WS_FS，等 WCKENL_FS 和 tWCKPRE 静态阶段结束，再发 MRW。训练期间 WCK 必须持续翻转，允许的命令也有限制（一般是 DES、ACT、PRE、REF、RD、MRW、MRR、MPC、RDC 等，具体以 JEDEC 表为准）。这些限制如果被测试序列破坏，VIP 应该报协议错误。

Read gate 的验证重点是“窗口边界”：

- gate 提前/延后若干个 UI，读数据是否仍然正确。
- RDQS preamble/postamble 配置改变后，gate 是否跟着调整。
- 从低功耗退出或切频后，RDQS 是否重新进入正确的模式。
- Enhanced RDQS 进入/退出时，RDQS 的高阻/低阻状态和 tERQE/tERQX 是否满足。
- gate 训练期间插入 RD/WR，是否被正确阻止。

[![LPDDR5 读眼图、Vref 与 read gate](/uploads/lpddr5/training-eye.svg)](/uploads/lpddr5/training-eye.svg)

左图是读眼图：Vref 偏上或偏下会把高/低电平判错，采样点偏左或偏右会采到跳变沿；训练的目标是把采样点放到眼图中心，而不是“能找到一组合法值”。右图是 read gate 的三种位置：太早会采到前导，太晚会在 burst 内部才开始采样，都会丢数据。低功耗退出、切频后第一次读，是 gate 最容易失锁的场景。

验证训练时不要只跑“训练通过”这一种结果。建议给每个 DQ 独立的 Vref eye、jitter 和 skew，构造“刚好能收敛”“收敛到边界”“完全不能收敛”三类用例，并检查训练失败后的重试、回退和报错路径。

### 7.7 Read DQ、WCK-DQ 与 Write DQ 训练

Read gate 解决“什么时候开始采”，Read DQ 解决“每一 bit 采在哪个位置、Vref 用多少”。LPDDR5 用 MR31~MR34 存放训练图案，由 MR20 控制 pattern mode；控制器发 RDC（Read DQ Calibration）命令，DRAM 把图案驱动到 DQ 上，控制器逐 bit 调整延迟和 Vref，直到眼图居中。验证时要覆盖：

- 每个 Byte Lane、每个 DQ 独立的延迟和 Vref。
- 图案的 0/1 翻转、walking 1、walking 0、棋盘格等组合。
- DBI 打开时，训练图案是否被正确翻转/还原。
- x8 byte mode 下只训练 DQ[7:0]，高字节不参与。
- 训练失败/超时后的重试和恢复。

WCK-DQ training 则通过 Write FIFO（WFF）和 Read FIFO（RFF）来做。控制器先发 CAS WS_WR，再发 WFF 把训练数据写进 DRAM 的 FIFO；然后发 CAS WS_RD 和 RFF 把数据读回来，比较后调整 DQ 相对 WCK 的延迟。FIFO 深度通常是 8 个 BL16，也就是每个引脚最多 128 拍；超过 8 个 WFF 会覆盖最早的数据，少于 8 个则未写 entry 的内容不确定。验证时要注意 FIFO 指针在复位、掉电、深睡眠、Self-Refresh 后会被清空，不能跨状态复用旧数据。

Write DQ training 更接近传统的写均衡：控制器发写命令和训练图案，DRAM 在 WCK 边沿采样，控制器根据读回结果调整每个 DQ 的延迟和 Vref。写方向还要考虑：

- 写前导/后导的长度和位置。
- DFE（Decision Feedback Equalizer）打开/关闭时的窗口变化。DFE 是 DRAM 接收端的均衡，不是训练本身，但训练时必须覆盖 DFE 的两种配置。
- ODT 和 NT-ODT 的设置，特别是多 Rank 切换时。
- Write DBI 打开时，DMI 的翻转是否和 DQ 对齐。
- Link ECC 打开时，RDQS_t 作为 parity 的时序。

Link ECC 场景下，RDQS_t 在写操作中不再是普通的读选通，而是 parity 引脚。此时要做 WCK-RDQS_t/Parity training：通过 MR46 OP[2] 进入 FIFO RDQS 训练，或者通过 MR26 OP[7] 进入 read/write based 训练，把 RDQS_t、DQ、WCK 三者的时序对齐。这个训练通常要求 WCK 频率高于 1600 MHz，并且只在 Link ECC 打开时才有意义。验证时如果漏掉这一步，写 ECC 场景下会出现“数据对、parity 错”的奇怪现象。

另外还有 Rx offset calibration：通过 MR15 OP[7] 控制，让 DRAM 接收端在当前电源/温度下重新校准 DQ 的 offset。训练期间 DQ 可以悬空，但要求 WCK2CK 已同步、WCK 在最高频、DQ ODT 打开。验证时重点检查 tOSCAL 等待时间和训练前后的 MR 状态。

### 7.8 Vref、FSP 与 DVFS

Vref 分 Vref(CA) 和 Vref(DQ)。CA 的 Vref 影响命令采样，DQ 的 Vref 影响数据采样；前者在 CBT 里训练，后者在读/写 DQ 训练里逐 bit 调整。Vref 不是“设一个全局值就完事”，很多器件支持 per-bit 或 per-byte 的 Vref，验证时要确认 VIP 的 Vref eye 模型和 DUT 的 MR 配置一致。

FSP（Frequency Set Point）是 LPDDR5 的频点配置组。LPDDR5 通常有 3 组 FSP，每组可以保存一套延迟、Vref、ODT、CBT 使能等参数。切频时，控制器先写目标 FSP 的寄存器，再发频率切换命令，等 PLL/时钟稳定后使用对应 FSP 的参数。验证时要覆盖：

- 每个 FSP 单独做 CBT、WCK2CK、read/write DQ 训练。
- 切频过程中 WCK/CK 的比例、PLL 锁定、VDDQ 电压是否按顺序变化。
- 切频后第一次读写是否使用新 FSP 的参数，而不是旧参数。
- 切频失败/超时后的回退路径。
- DVFS 下 VDDQ 从 0.5 V 到 0.3 V（或反向）时，CBT/DQ 训练是否需要重做。

低功耗退出也类似。Power-Down、Self-Refresh、Deep Sleep 退出后，WCK 可能重新启动，DQ 的 ODT 和 Vref 可能变化，某些状态会要求重新做 WCK2CK 同步或 DQ 训练。测试用例不能只检查“退出成功”，还要检查“退出后的第一次读写”。

### 7.9 在 SVT VIP 里验证训练

SVT LPDDR VIP 通常支持完整初始化和 bypass 初始化两种模式。`bypass_initialization=1` 适合快速调试命令/数据路径，但它会跳过 CBT、WCK2CK、DQ 训练等流程，把所有训练相关的 bug 都藏起来。建议至少保留一组“完整初始化”的回归，并在 bypass 模式下单独验证命令和数据路径，两者不要混为一谈。

VIP 的训练相关能力通常包括：

- 初始化/训练序列的建模和协议检查。
- WCK、DQ、DMI、RDQS 的 skew/jitter 配置。
- 每个 DQ 独立的 Vref eye 和延迟模型。
- 训练失败、超时、图案错误等错误注入。
- 训练状态、MR 读写、FSP 切换的覆盖率。
- 和 Verdi Protocol Analyzer 的集成，能看命令、数据和状态。

具体类名、回调名和配置字段在不同版本里差异较大，下面只是伪代码，用来说明“在哪里挂钩子”：

```systemverilog
class lpddr5_train_cb extends uvm_callback;
  `uvm_object_utils(lpddr5_train_cb)

  function new(string name = "lpddr5_train_cb");
    super.new(name);
  endfunction

  virtual task pre_training(string mode, int fsp);
    `uvm_info("TRAIN", $sformatf("enter %s training, fsp=%0d", mode, fsp), UVM_LOW)
    // 在这里检查 DQ[7]、WCK、MR18/MR13 的状态
  endtask

  virtual task post_training(string mode, bit pass);
    `uvm_info("TRAIN", $sformatf("%s training %s", mode, pass ? "PASS" : "FAIL"), UVM_LOW)
  endtask
endclass
```

训练覆盖率可以这样组织：

```systemverilog
covergroup lpddr5_train_cg;
  cp_mode: coverpoint train_mode {
    bins mode1 = {1};
    bins mode2 = {2};
  }
  cp_ratio: coverpoint wck_ck_ratio {
    bins r2 = {2};
    bins r4 = {4};
  }
  cp_result: coverpoint train_result {
    bins pass    = {1};
    bins timeout = {2};
    bins fail    = {3};
  }
  cp_fsp: coverpoint fsp {
    bins fsp0 = {0};
    bins fsp1 = {1};
    bins fsp2 = {2};
  }
  cx_mode_ratio: cross cp_mode, cp_ratio;
  cx_result_fsp: cross cp_result, cp_fsp;
endgroup
```

训练用例建议覆盖：

- 正常 CBT Mode 1/Mode 2，训练后读写正确。
- CBT 超时、DQ[6:0] 图案错误、DQ[7] 提前拉低，检查恢复。
- WCK2CK 进入/退出、延迟扫描到边界、DCA 后重新 leveling。
- Read gate 提前/延后、RDQS toggle/enhanced 模式切换。
- Read DQ 逐 bit 训练，部分 bit 失败时的重试。
- WCK-DQ 的 WFF/RFF 指针回绕、8 个 FIFO 全覆盖。
- Write DQ + DFE 开/关、Write DBI、Link ECC parity。
- 每个 FSP 单独训练，切频后第一次读写。
- 低功耗退出、复位、掉电后重新训练。
- 多 Rank 下逐 Rank 训练，CS 和 ODT 隔离。
- 训练过程中插入刷新/低功耗请求，检查优先级和错误处理。

最后提醒一句：VIP 的 skew/jitter 模型是“可配置的近似”，不是硅片上的完整模拟。它能帮你覆盖训练算法、状态机和边界条件，但不能替代 PHY 的模拟仿真、板级 SI 分析和硅后测试。把 VIP 当成“可控的虚拟板级环境”，而不是“真实器件的替代品”，验证结果才可信。

## 八、低功耗与可靠性特性

LPDDR5 的低功耗特性很多，验证时容易陷入“每个状态都测一遍”的体力活。更有效的方法是先画出状态转换图，再针对每条边和每个边界条件设计用例。

### 8.1 电源状态

常见的状态包括：

- Active：正常读写。
- Idle：没有事务，但时钟和电源仍然开启。
- Power-Down：通道进入低功耗，退出后需要重新同步。
- Self-Refresh：DRAM 自己刷新，控制器可以关闭部分时钟。
- Deep Sleep：更深的低功耗状态，退出时间更长。
- DVFS/DVFSC：动态调整频率和电压，涉及频率切换和时序重配置。

[![LPDDR5 低功耗状态与刷新插入](/uploads/lpddr5/low-power-states.svg)](/uploads/lpddr5/low-power-states.svg)

图中把 Power-Down、Self-Refresh、Deep Sleep 的进入/退出和刷新插入画在一起：PDE/PDX 要等 tXP，SRE/SRX 要等 tXSR，DSM 退出时间更长；Active 掉电会丢失开行状态，Self-Refresh 退出后通常要重新 ACT。低功耗不是“关掉时钟”，而是“关掉之后还能不能正确回来”。

验证重点不是“能不能进入”，而是“进入和退出的边界”：

- 有未完成事务时请求进入低功耗，控制器是等待完成还是拒绝？
- 刷新正在进行时进入 Self-Refresh，刷新状态如何保存？
- 退出低功耗后，第一次读写是否需要额外的同步或训练？
- 频率切换时，WCK/CK 比例、时序参数和模式寄存器是否一起更新？
- 低功耗期间收到新的请求，唤醒延迟是否满足系统要求？

验证时建议把“进入”和“退出后的第一次访问”分开看：进入前有没有未完成事务、刷新是否在进行、退出后 WCK 是否重新同步、DQ ODT/Vref 是否恢复、是否需要重新训练。很多低功耗 bug 不是进不去，而是出来后第一次读错，或者第二次进入时状态没清干净。

### 8.2 刷新与 RFM

LPDDR5 支持 All-Bank Refresh、Per-Bank Refresh 和 Refresh Management。RFM 用于在高负载下管理刷新，避免某些 Bank 长时间得不到刷新。LPDDR5X 还增加了 DRFM/ARFM 等更细的刷新管理机制。

验证时要关注：

- 刷新命令与读写命令的冲突处理。
- 刷新期间 Bank 状态是否保持。
- 刷新结束后，未完成的事务是否能继续。
- 刷新频率变化时，控制器是否按新的 tREFI 插入刷新。
- RFM 触发条件、优先级和恢复流程。

[![LPDDR5 刷新插入与冲突](/uploads/lpddr5/refresh-rfm.svg)](/uploads/lpddr5/refresh-rfm.svg)

图中把 All-Bank Refresh、Per-Bank Refresh 和 RFM 分开画：REFab 让整个通道进入 tRFC 阻塞窗，窗口内不能发 RD/WR/PRE/ACT；REFpb 只阻塞目标 Bank，其他 Bank 可以继续；RFM 是高负载下的刷新管理，RFMab 同样会阻塞。刷新不是背景噪声，它会改变 Bank 状态、占用带宽，还会和低功耗请求竞争。

验证刷新时，除了“刷新命令发出去了”，还要检查刷新前后的访问：刷新前有没有未完成事务、刷新后是否重新 ACT、访问正在刷新的 Bank 是否被正确阻塞、RFM 是否被静默丢弃、tREFI 是否随温度档更新。

### 8.3 链路 ECC、DBI 与数据可靠性

LPDDR5 的链路 ECC 用于在传输过程中发现和纠正错误。读方向通常使用 DMI 作为 parity，写方向使用 RDQS 作为 parity；具体实现要以规格书和器件为准。DBI 则通过反转数据总线来降低同时翻转，改善信号完整性。

验证这些特性时，VIP 的错误注入能力非常有用：

- 在 DQ 上注入单比特/多比特错误，检查 ECC 是否能纠正或报告。
- 在 DMI/RDQS parity 上注入错误，检查链路 ECC 的行为。
- 打开/关闭 DBI，检查数据反转逻辑和 scoreboard 是否一致。
- 使用 Write-X 写入固定图案，检查未初始化区域的读回值。
- 使用 Data Copy 在存储区之间复制数据，检查源/目的地址和长度边界。

这里要提醒一点：ECC 和 DBI 会改变总线上看到的数据，但不应改变“逻辑数据”。scoreboard 最好在 VIP 的 transaction 层或后门层比较逻辑数据，而不是直接比较 DQ 引脚上的原始值。否则打开 DBI 后，scoreboard 会把正常的数据反转误判为错误。

## 九、验证环境的总体架构

LPDDR5 验证环境通常有三种 DUT 形态：

1. DUT 是内存控制器（MC），输出 DFI 接口。此时需要 DFI VIP + LPDDR5 PHY 模型 + LPDDR5 内存 VIP，或者用集成好的 PHY VIP 把 DFI 转成 JEDEC 接口。
2. DUT 是 PHY，输入 DFI，输出 JEDEC 接口。此时需要 DFI VIP 作为控制器侧激励，LPDDR5 VIP 作为内存模型。
3. DUT 是包含控制器和 PHY 的子系统，直接输出 JEDEC 接口。此时 LPDDR5 VIP 作为内存模型，DFI 可能只在内部可见，可以用 monitor 或探针观察。

对初学者来说，最容易上手的是第 3 种：DUT 对外就是 LPDDR5 引脚，VIP 作为 DRAM 模型响应读写。下面以这种拓扑为例。

```text
+-------------------+        JEDEC 引脚        +----------------------+
|                   |  CK/WCK/CA/DQ/DQS/...   |                      |
|   DUT             |<----------------------->|  SVT LPDDR5 VIP      |
|   (MC + PHY)      |                         |  (memory model)      |
|                   |                         |                      |
+-------------------+                         +----------+-----------+
                                                          |
                                                          | monitor / backdoor
                                                          v
                                                   +------+------+
                                                   |  scoreboard |
                                                   |  coverage   |
                                                   +-------------+
```

一个典型的 UVM 环境包含：

- `lpddr5_test`：选择配置、启动虚拟序列、控制测试时长。
- `lpddr5_env`：例化 VIP agent、scoreboard、coverage collector。
- `svt_lpddr_agent`：SVT VIP 提供的 LPDDR agent，内部包含 sequencer、driver、monitor。
- `lpddr5_scoreboard`：比较 DUT 访问和 VIP 内存内容。
- `lpddr5_coverage`：收集命令、地址、状态、时序和错误场景的覆盖率。
- `virtual_sequencer`：协调 DUT 侧激励（AXI/DFI/寄存器）和 VIP 侧操作。

[![SVT LPDDR5 VIP 验证环境拓扑](/uploads/lpddr5/vip-topology.svg)](/uploads/lpddr5/vip-topology.svg)

图中把 DUT、VIP、scoreboard、coverage、protocol analyzer 和 sequences 的关系画清楚：DUT 发命令，VIP 作为 DRAM 模型响应；monitor 把命令/数据送给 scoreboard 和 coverage；backdoor 用于初始化、dump 和调试；sequences 从 DUT 侧发起 AXI/DFI 激励。VIP 不只是“内存模型”，它还提供协议/时序检查、覆盖率、后门和波形分析。

搭环境时最常见的错误是“只连了数据路径，没连观察路径”：scoreboard 拿不到事务、coverage 收不到命令、protocol analyzer 看不到 Bank 状态，最后只能靠猜。建议先把 monitor 的 analysis port、coverage 的采样点和后门路径接通，再开始跑读写。

SVT VIP 的 memory agent 大多数时候是“被动响应者”：DUT 发命令，VIP 按协议返回数据。测试用例的主要激励其实在 DUT 侧，比如通过 AXI 发起读写、通过寄存器配置控制器、通过 DFI 发起低功耗请求。VIP 侧更多是配置、后门访问、错误注入和监控。

## 十、SVT VIP 集成步骤

下面按“从零开始”的顺序，说明一个最小集成流程。代码是示意性的，重点是结构和配置思路；实际类名、字段名请以你手里的 VIP 版本为准。

### 10.1 找到 VIP 和 example

安装完 VIP 后，通常可以在类似下面的目录找到 LPDDR5 相关内容：

```text
$DESIGNWARE_HOME/vip/svt/lpddr_svt/latest/
  ├── doc/                 # class reference、user guide、release note
  ├── examples/            # UVM/SV example testbench
  ├── include/             # VIP package 和接口
  └── ...
```

建议先跑通 example，再把自己的 DUT 接进去。example 里通常已经包含：

- VIP package 的编译顺序。
- `svt_lpddr5_jedec_chip_vif` 的例化和连接。
- `svt_lpddr_configuration` 的配置方法。
- part number 选择和时序加载。
- monitor、scoreboard、coverage 的连接示例。

很多集成问题其实是编译顺序、package 导入或 interface 路径不对。先把 example 跑通，可以排除掉一大半环境问题。

### 10.2 例化接口

SVT VIP 一般会提供 JEDEC 接口，例如 `svt_lpddr5_jedec_chip_vif`。在 top 里例化它，并把 DUT 的 LPDDR5 引脚接上去：

```systemverilog
module tb_top;
  import uvm_pkg::*;
  import svt_lpddr_uvm_pkg::*;   // 实际 package 名以 VIP 为准

  logic rst_n;
  logic lpddr_ck_t, lpddr_ck_c;
  logic lpddr_wck_t, lpddr_wck_c;
  // ... CA、DQ、DQS、DMI、CS 等信号

  svt_lpddr5_jedec_chip_vif lpddr5_vif();

  // 这里用 assign 或 interface 内的 clocking block 连接 DUT
  // 具体信号名以 VIP interface 定义为准

  initial begin
    uvm_config_db#(virtual svt_lpddr5_jedec_chip_vif)::set(
      null, "*", "lpddr5_vif", lpddr5_vif
    );
    run_test();
  end
endmodule
```

实际项目中，DUT 和 VIP 的接口方向、差分对、时钟命名可能不同，建议单独写一个 `lpddr5_if_wrapper` 做信号映射，不要把 DUT 的层次化路径直接写进 VIP 配置里。这样以后换 DUT 或换 VIP 版本时，改动会小很多。

### 10.3 配置对象

SVT LPDDR VIP 的核心配置类是 `svt_lpddr_configuration`。常见的配置项包括：

- `vip_type`：选择 LPDDR5、LPDDR4 等协议。
- `vif_type`：选择 JEDEC chip、DFI 等接口形态。
- `bypass_initialization`：是否跳过 VIP 的初始化流程。
- `enable_checks`：打开协议/时序检查。
- `enable_cov`：打开功能覆盖率。
- part number / density / channel / rank / data rate / timing 等。

一个简化的配置类如下：

```systemverilog
class lpddr5_cfg extends svt_lpddr_configuration;
  `uvm_object_utils(lpddr5_cfg)

  function new(string name = "lpddr5_cfg");
    super.new(name);

    vip_type = svt_lpddr_type::LPDDR5;
    vif_type = svt_lpddr_configuration::JEDEC_CHIP;

    // 建议先用完整初始化跑通，再考虑 bypass
    bypass_initialization = 0;

    // 打开检查和覆盖率；回归时可按需关闭 transaction trace
    enable_checks = '{default: 1};
    enable_cov    = 6'b111111;

    // 下面这些字段在不同版本中可能叫法不同，按 class reference 填写
    // data_rate   = 6400;
    // density     = 16;       // Gb
    // channel_num = 2;
    // rank_num    = 1;
  endfunction
endclass
```

如果 VIP 支持 part number 选择，建议优先使用真实 part number，而不是手写所有时序参数。常见写法是：

```systemverilog
svt_lpddr5_vendor_part part;
part = svt_mem_part_mgr#(
  svt_lpddr5_vendor_part,
  lpddr5_part_number_policy
)::pick();

if (part != null) begin
  cfg.load_prop_vals(part.get_cfgfile());
end
else begin
  `uvm_fatal("CFG", "cannot find LPDDR5 part number")
end
```

part number 里包含了密度、位宽、速度等级、时序和模式寄存器默认值。用 part number 的好处是配置更接近真实器件，坏处是不同厂商的 part number 可能不在同一个 VIP 版本里。如果找不到目标器件，可以用 JEDEC generic part number，或者用 VIP 的 virtual part number 功能。

### 10.4 创建 agent 并连接 VIF

在 env 里创建 `svt_lpddr_agent`，把配置对象和 VIF 传给它：

```systemverilog
class lpddr5_env extends uvm_env;
  `uvm_component_utils(lpddr5_env)

  lpddr5_cfg        cfg;
  svt_lpddr_agent   mem_agent;
  lpddr5_scoreboard scb;

  function new(string name = "lpddr5_env", uvm_component parent = null);
    super.new(name, parent);
  endfunction

  function void build_phase(uvm_phase phase);
    super.build_phase(phase);

    cfg = lpddr5_cfg::type_id::create("cfg");
    scb = lpddr5_scoreboard::type_id::create("scb", this);

    uvm_config_db#(svt_lpddr_configuration)::set(
      this, "mem_agent", "cfg", cfg
    );

    mem_agent = svt_lpddr_agent::type_id::create("mem_agent", this);
  endfunction

  function void connect_phase(uvm_phase phase);
    super.connect_phase(phase);

    // 端口名以 class reference 为准，常见为 item_observed_port
    mem_agent.monitor.item_observed_port.connect(scb.item_export);
  endfunction
endclass
```

这里的 `item_observed_port` 只是常见命名。不同 VIP 版本可能叫 `item_started_port`、`ap_port` 或 `analysis_port`。集成时先在 class reference 里搜索 `svt_lpddr_agent` 和 `monitor`，确认端口类型和 transaction 类型，再写连接代码。

### 10.5 后门访问与内存初始化

memory VIP 的一个重要作用是后门访问。你可以在仿真开始前预置内存内容，也可以在测试结束后 dump 内存做比对。常见写法如下：

```systemverilog
svt_mem_backdoor mem_bd;
svt_mem_addr_t   start_addr = '0;
svt_mem_addr_t   end_addr   = (1 << cfg.addr_width) - 1;

mem_bd = mem_agent.mem_sequencer.get_backdoor();

// 用固定值初始化，避免 X 传播
mem_bd.initialize(svt_mem_backdoor::INIT_CONST, '0, start_addr, end_addr);

// 写入/读取某个地址（方法名以 VIP 版本为准）
mem_bd.write(32'h0000_1000, 64'h0123_4567_89ab_cdef);
mem_bd.read (32'h0000_1000, read_data);

// 测试结束后 dump
mem_bd.dump("mem_dump.memh", "MEMH", 1, start_addr, end_addr);
```

后门访问不经过协议，所以适合做初始化和最终比对，但不能代替前门测试。一个常见错误是：所有测试都用后门预置数据，然后只在前门读一次，就认为“读写都验证了”。实际上写命令、写数据、DBI、ECC、时序和 Bank 状态都没有被充分覆盖。

### 10.6 测试类与虚拟序列

VIP 是 memory model，测试的主要激励来自 DUT 侧。一个典型的 test 会：

1. 等待复位释放。
2. 配置 DUT 的时钟、频率、寄存器。
3. 等待 VIP 初始化/训练完成。
4. 通过 DUT 的 AXI/DFI 接口发起读写。
5. 用 scoreboard 或后门比对数据。
6. 检查覆盖率和错误计数。

示意代码如下：

```systemverilog
class lpddr5_smoke_test extends uvm_test;
  `uvm_component_utils(lpddr5_smoke_test)

  lpddr5_env env;

  function new(string name = "lpddr5_smoke_test", uvm_component parent = null);
    super.new(name, parent);
  endfunction

  function void build_phase(uvm_phase phase);
    super.build_phase(phase);
    env = lpddr5_env::type_id::create("env", this);
  endfunction

  task run_phase(uvm_phase phase);
    phase.raise_objection(this);

    // 1. 等待 DUT/VIP 复位和初始化完成
    // 2. 启动 DUT 侧读写序列
    // 3. 等待所有事务完成
    // 4. 触发 scoreboard 最终检查

    phase.drop_objection(this);
  endtask
endclass
```

如果 DUT 侧是 AXI 接口，可以写一个 AXI master sequence，把地址、长度、burst 类型随机化，再通过 scoreboard 记录期望值。如果 DUT 侧是 DFI 接口，则需要 DFI VIP 或控制器模型来产生 DFI 命令。无论哪种方式，LPDDR5 VIP 都只负责“像 DRAM 一样响应”，不要指望它替你产生 DUT 侧的业务流量。

## 十一、典型测试用例清单

下面是一份可以直接改写成测试计划的清单。建议按“先通后全、先静后动、先正常后异常”的顺序推进。

### 11.1 初始化与配置

- 上电复位，检查 VIP 初始化流程是否完成。
- 遍历所有模式寄存器，做 MRW/MRR 回读。
- 检查默认 part number 的时序参数是否加载正确。
- 检查不同 density、channel、rank 配置下的地址空间。
- 检查 ZQ 校准命令和校准后的 ODT 配置。
- 检查 WCK:CK 2:1/4:1 两种比例。
- 检查 CBT、写均衡、读训练的正常和超时场景。

### 11.2 基本读写

- 单地址写后读，覆盖所有 Bank。
- 连续 Burst 读写，覆盖 BL16/BL32。
- 行边界、列边界、Bank 边界、Rank 边界。
- 不同地址映射策略下的读写一致性。
- 写后读、读后写、读写交替。
- 打开行后连续读写，再关闭行。
- 不同 Bank 的并发访问，检查 tRRD/tFAW。
- 同一 Bank 的行冲突，检查 tRC/tRP。

### 11.3 刷新与低功耗

- 正常流量下插入 All-Bank Refresh。
- Per-Bank Refresh 与读写并发。
- 刷新前后访问同一 Bank。
- RFM 触发和恢复。
- Power-Down 进入/退出，检查退出后的第一次访问。
- Self-Refresh 进入/退出，检查刷新状态。
- Deep Sleep 进入/退出，检查唤醒延迟。
- DVFS 频率切换，检查时序参数和 WCK/CK 比例。
- 低功耗期间收到新请求，检查控制器仲裁。

### 11.4 可靠性与特殊功能

- 链路 ECC 单比特/多比特错误注入。
- DBI 打开/关闭时的数据一致性。
- Write-X 写入固定图案。
- Data Copy 的源/目的地址、长度和重叠区域。
- ODT/ NT-ODT 配置切换。
- CA 训练失败后的恢复。
- 温度降额（temperature derating）下的时序检查。
- 多 Rank 切换和 CS 时序。

### 11.5 错误与异常

- 非法命令、非法模式寄存器地址。
- 时序违例：tRCD 不足、tRP 不足、tWR 不足。
- 刷新期间访问、掉电期间访问。
- 训练超时、训练图案错误。
- DQ/DQS 上的 X 传播。
- 复位中途、时钟停止、WCK 停止。
- VIP 错误注入后的恢复流程。

一个可执行的错误注入矩阵如下，重点是“注入之后检查什么”，而不是只把错误打进去：

| 注入点 | 注入方式 | 期望行为 | 常见漏测 |
| --- | --- | --- | --- |
| CA / 命令 | 翻转 CA bit、发非法命令 | VIP 报协议错或拒绝命令 | 只看数据不看命令 |
| DQ 单 bit | 写后读翻转一位 | Link ECC 纠正或报告 | 没打开 ECC |
| DMI parity | 翻转 DMI | 读方向 ECC 报错 | DMI 角色配错 |
| RDQS_t parity | 翻转 parity 引脚 | 写方向 ECC 报错 | 漏做 parity 训练 |
| 训练图案 | 改 MR31~MR34 | 训练失败、重试或回退 | 训练超时未检查 |
| 刷新冲突 | 在 tRFC 内发 RD | VIP 报时序/协议违例 | 刷新被优化掉 |
| 低功耗退出 | 缩短 tXP/tXSR | 首读失败或报错 | 只测进入不测退出 |
| 地址别名 | 改 Bank 模式 | scoreboard 地址错 | 只跑单 Bank |

错误注入的目的不是“制造一个错误”，而是验证错误被检测、被上报、被恢复。注入后至少要检查三件事：checker 有没有报、scoreboard 有没有把错误数据当成正确数据、系统能不能回到可继续工作的状态。

### 11.6 开行、读写与训练联合场景

单独测训练和单独测读写都容易过，真正难的是把它们串起来：

- 每个 FSP 训练完成后，立刻做同一行连续读、换行读写、跨 Bank Group 读写。
- 训练完成后先写后门 pattern，再前门读，检查训练是否真的把数据窗口打开。
- CBT 结束后检查 MRW/MRR 回读，再切 FSP，确认新频点使用的是新参数。
- WCK2CK leveling 后立刻做第一次读，再插入 DCA，重新 leveling，再做第一次写。
- Read gate/Read DQ 训练后，从低功耗退出，检查是否需要重新 gate。
- Write DQ 训练后打开 Write DBI、Link ECC，检查 DMI/RDQS_t 的角色切换。
- 在训练过程中注入刷新、Power-Down 请求或 MRR，确认这些命令被拒绝或排队，而不是破坏训练状态。
- 训练失败后回退到上一个 FSP，检查是否还能正常读写，而不是直接挂死。
- 多 Rank 下逐个 Rank 训练，训练完 Rank0 后切到 Rank1，再切回来做读写。
- 温度/电压偏移模型打开后重新训练，检查延迟和 Vref 是否收敛到新的窗口。

这些场景最适合放在一个“训练 + 读写 + 低功耗”的联合 test 里，用随机化控制顺序和间隔，用 coverage 保证每个组合都跑到。比起单独堆几十个定向 case，这种组织方式更容易暴露状态机之间的相互影响。

### 11.7 覆盖率模型

功能覆盖率不要把“跑过的 case 数”当指标，而要覆盖状态和边界。一个够用的 LPDDR5 coverage 至少包含：

| 维度 | 建议 bin |
| --- | --- |
| 命令 | ACT/PRE/RD/WR/MRW/MRR/REF/RFM/PD/SR 的组合与非法组合 |
| Bank 状态 | row hit、row miss、bank conflict、auto-precharge、tFAW 边界 |
| 地址 | 每个 Bank、行边界、列边界、Rank 切换、通道交错 |
| 数据 | BL16/BL32、DBI 开/关、Mask、Link ECC、Write-X、Data Copy |
| 训练 | 每个 FSP、CBT、WCK2CK、read gate、read/write DQ、RDQS/parity |
| 低功耗 | PD/SR/DSM 进入退出、退出后首读、刷新与低功耗竞争 |
| 时序 | 最小合法间隔、边界+1、边界-1（错误注入） |
| 错误 | 协议违例、时序违例、ECC 单/多比特、训练超时、恢复路径 |

覆盖率的目的是回答“还有哪些组合没跑到”，而不是“跑了多少条”。建议把每个 bin 和一条具体的测试用例或随机约束关联起来，避免出现“覆盖率 100% 但关键场景没跑”的假收敛。

## 十二、常见坑与调试方法

### 12.1 part number 和时序不匹配

这是最常见的问题。现象是 VIP 报大量 timing violation，但 DUT 的行为看起来“按规格书是对的”。原因可能是：

- VIP 用的是某个厂商的 part number，而 DUT 按 JEDEC generic timing 配置。
- 数据率、tCK、WCK:CK 比例没有一起更新。
- 温度降额没有打开，低温/高温时序不同。
- 刷新间隔 tREFI 和控制器配置不一致。

排查方法：先把 VIP 的配置对象打印出来，确认 density、channel、rank、data rate、tCK、part number、timing 文件都符合预期；再对比 DUT 的寄存器配置。不要只看“仿真能不能跑”，要看“跑的是不是同一颗器件”。

### 12.2 VIF 连接和时钟/复位

VIP 的 interface 通常包含大量信号，漏接一个 `WCK_c`、`CS` 或 `DMI` 都可能导致奇怪的行为。建议：

- 用 interface wrapper 统一映射，避免在多个地方手写信号。
- 检查差分对的极性和命名。
- 确认 CK/WCK 是否真的在翻转。
- 确认复位释放顺序和 VIP 初始化顺序一致。
- 用波形或 Verdi Protocol Analyzer 看 VIP 是否收到命令。

### 12.3 bypass 初始化掩盖问题

`bypass_initialization = 1` 可以让 VIP 跳过初始化，快速进入读写。这对调试很方便，但如果所有回归都用 bypass，初始化相关的 bug 就永远不会暴露。建议至少保留一组“完整初始化”的回归，并在 bypass 模式下单独验证命令/数据路径。

### 12.4 scoreboard 比较层级不对

LPDDR5 的总线上有 DBI、ECC、preamble/postamble、RDQS 等附加信息。如果 scoreboard 直接比较 DQ 引脚，打开 DBI 或 ECC 后就容易误判。建议：

- 在 VIP transaction 层比较逻辑地址和数据。
- 或者用后门读取 VIP 内存，与 DUT 侧的期望值比较。
- 对 ECC 错误注入场景，单独检查错误状态和中断，不要只看数据。

### 12.5 训练和低功耗的超时

训练和低功耗退出都可能耗时很长。测试用例如果只等固定时间，容易在慢速仿真或不同 seed 下超时。建议：

- 用 VIP 的状态/回调等待“训练完成”事件，而不是固定 delay。
- 给训练和低功耗设置合理的超时，并检查超时后的恢复。
- 在 coverage 中记录训练模式、超时和重试次数。

### 12.6 调试工具

SVT VIP 通常和 Verdi Protocol Analyzer 集成，可以看命令、数据、Bank 状态、模式寄存器、WCK 同步状态等。遇到问题时，建议按下面的顺序排查：

1. 看 VIP 日志中的第一条错误，不要被后面的级联错误带偏。
2. 用 Protocol Analyzer 看命令序列，确认 ACT/PRE/RD/WR 的顺序。
3. 看 Bank 状态和刷新状态，确认命令是否在合法状态。
4. 看 WCK/CK 和 DQ/DQS 的波形，确认时钟和数据窗口。
5. 看 scoreboard 的期望值和实际值，确认地址映射和数据宽度。
6. 如果是训练问题，看训练状态机和超时计数。

[![LPDDR5 异常定位流程](/uploads/lpddr5/debug-flow.svg)](/uploads/lpddr5/debug-flow.svg)

这张图是排查顺序，不是根因列表：先复现，再看第一条错误，再对齐 part number/MR/timing，再查地址映射和 Bank 状态，再查 DBI/ECC/训练，最后才怀疑 VIP 或 RTL。顺序反了，很容易在级联错误里绕圈。

[![LPDDR5 异常全景图](/uploads/lpddr5/anomaly-map.svg)](/uploads/lpddr5/anomaly-map.svg)

异常全景图把常见问题按六类归档：命令/协议、时序、数据、训练、电源/刷新、性能/覆盖。下面这张速查表给出每一类最常见的现象、第一检查点和波形特征，可以直接贴到调试笔记里。

| 现象 | 第一检查点 | 波形特征 | 常见根因 |
| --- | --- | --- | --- |
| 读回数据错，但地址没越界 | DUT/VIP 的 BG/BA/row/col 译码 | 命令地址对得上，后门 Bank 对不上 | 地址映射或 Bank 模式不一致 |
| VIP 报 tRCD/tRP violation | ACT/PRE 的起点和 CK 数 | 命令间隔明显小于 timing 表 | 控制器排布过紧或参数配小 |
| 写后立刻读读到旧数据 | tWTR、WL、写缓冲 | RD 命令在写 burst 结束前发出 | 方向切换或写完成建模错 |
| 读 burst 末尾几位错 | read gate、RDQS 后导 | gate 偏晚或 RDQS 提前关 | gate 训练/低功耗退出失锁 |
| 训练总是超时 | 训练序列、FSP、Vref | 训练状态机停在某一步 | 序列缺命令或模型不收敛 |
| 低功耗退出后首读错 | tXP/tXSR、WCK 同步 | 退出后 WCK 未稳定就发 RD | 恢复序列或时钟切换错 |
| 刷新附近随机错 | tRFC、刷新前后 ACT | RD/WR 落在 tRFC 窗口内 | 刷新调度或 Bank 状态错 |
| DBI 打开后数据比对错 | scoreboard 比较层级 | DQ 翻转但事务数据正确 | 在引脚层比较逻辑数据 |
| Mask 写后未屏蔽字节被改 | DMI/Mask 解码 | DMI 有效但 scoreboard 未跳过 | scoreboard 未处理 mask |
| Link ECC 场景 parity 错 | RDQS_t 角色、ECC 训练 | 数据对、parity 错 | 漏做 RDQS/parity 训练 |
| 多 Rank 切换附近位错 | ODT/NT-ODT、CS | DQ 幅度低、眼图闭合 | ODT 开关时机错 |
| 性能不达标但功能正确 | 行命中率、tFAW、tCCD | 大量 PRE+ACT、同组冲突 | 调度策略或 Bank 映射差 |
| 仿真慢但没错 | 训练/低功耗等待 | 大量固定 delay | 用事件等待替代固定延时 |

这张表不是穷举，而是给“第一条错误”一个落点。真正定位时，仍然要回到波形：命令层看 CA/CS，数据层看 DQ/DMI/RDQS，状态层看 Bank/刷新/训练状态。三层能对上，问题基本就收敛了。

## 十三、从入门到进阶的学习路线

如果你刚开始接触 LPDDR5，建议按下面的顺序推进：

1. 先读 JEDEC JESD209-5C 的目录和命令表，建立整体框架，不要一开始就陷入每个时序参数。
2. 跑通 SVT VIP 的 example，理解 VIP 的 agent、configuration、interface、monitor 和 backdoor。
3. 用 VIP 作为 memory model，做一个最简单的读写测试，确认地址、数据、时钟和复位都正确。
4. 打开 VIP 的 protocol/timing checker，跑一组带随机延迟的读写，学会看第一条错误。
5. 加入初始化、WCK2CK 同步和训练场景，理解 bypass 与完整初始化的区别。
6. 加入刷新、Power-Down、Self-Refresh、Deep Sleep 和 DVFS。
7. 加入 ECC、DBI、Write-X、Data Copy、RFM 等特性。
8. 最后再做多 Rank、多通道、低功耗与性能混合场景，并把覆盖率收敛到验证计划。

LPDDR5 的学习曲线比较陡，但只要抓住“命令状态、时序、训练、低功耗、数据可靠性”这五条主线，就不会迷失在细节里。SVT VIP 是一个很好的加速器，它把协议检查和 memory model 做好了，让你可以把精力放在 DUT 的行为、场景设计和 bug 定位上。但 VIP 不是黑盒魔法：配置错一个 part number，或者 VIF 漏接一根 WCK，仿真就会用一堆看似合理的错误把你带偏。

## 十四、一次完整访问的波形示范

把前面的内容串起来，最直观的方式是看一条完整波形：开行、写、读、关行。下面这张图不是某个具体 part number 的实测波形，而是把关键信号放在同一时间轴上的示意图，用来建立“命令、WCK、DQ、DMI、RDQS 谁在什么时候动”的整体感觉。

[![LPDDR5 一次完整访问的波形：ACT、WR、RD、PRE 与 CK、CA、WCK、DQ、DMI、RDQS 的关系](/uploads/lpddr5/access-waveform.svg)](/uploads/lpddr5/access-waveform.svg)

读这张图时，建议按下面顺序看：

1. **先看 CK 和 CA。** 每个 CK 周期 CA 传 14 bit，ACT/WR/RD 都是 2 个 CK 的命令，PRE 是 1 个 CK。CS 只在命令的第一个 CK 拉高，第二个 CK 拉低，所以不要把 ACT-1/ACT-2 当成两条独立命令。
2. **再看 tRCD。** ACT 之后不能立刻发 WR，要等 tRCD；图里为了画得下做了压缩，真实值可能是十几拍。VIP 的 timing checker 就是从 ACT 的时间戳去算这条间隔的。
3. **然后看 WL。** WR 命令发出后，控制器并不是马上驱动 DQ，而是要等 WL 个时钟。WL 期间 DQ 总线还是空的，DMI 也还没有效；如果测试在 WL 之前就去采样 DQ，会看到 X 或旧值。
4. **写数据结束后看 tWR/tWTR。** 写 burst 结束到 PRE 要满足 tWR，到下一次 RD 要满足 tWTR。图里 tWR 和 tWTR 画在 DQ 下方，就是提醒这两条约束都从“写数据结束”起算，而不是从 WR 命令起算。
5. **读方向看 RL 和 RDQS。** RD 命令之后经过 RL，DRAM 才驱动 RDQS 和 DQ。RDQS 先给前导（tRPRE），DQ 在眼图中心被采样；burst 结束后给后导（tRPST）。read gate 训练就是决定 PHY 从哪一拍开始采样 RDQS。
6. **最后看 PRE。** 读 burst 结束到 PRE 要满足 tRTP；如果前面是写，则要满足 tWR。PRE 之后 Bank 回到 Idle，下一次访问又要重新 ACT。

在 VIP 波形里核对时，可以按“命令层 → 数据层 → 状态层”三层去看：

- **命令层**：CA 上的 ACT/WR/RD/PRE 是否和 DUT 侧的事务对得上，BG/BA/row/col 有没有译码错，AP 位有没有被误解析。
- **数据层**：WR 后的 DQ 是否在 WL 后出现、BL16/BL32 的拍数对不对、DMI 在写期间的角色（Mask/DBI/parity）是否符合 MR 配置、RD 后的 RDQS 前导/后导和 DQ 眼图是否满足 tDQSQ/tWCK2DQO。
- **状态层**：Bank 是否在 ACT 后进入 Active、PRE 后回到 Idle、RDAP/WRAP 是否自动关行、REF/Power-Down 是否打断了正常访问。

| 信号/事件 | 该看什么 | 常见异常 |
| --- | --- | --- |
| CS/CA | 命令边界、2 CK 命令、BG/BA/row/col | 把 ACT-2 当新命令、AP 位误解析 |
| CK/WCK | 比例、同步、频率切换 | WCK 未稳定就发命令 |
| DQ（写） | WL 后出现、burst 拍数、DBI/Mask | 写数据提前/延后、字节错位 |
| DQ（读） | RL 后出现、眼图、Vref | 读数据晚到、采样点偏 |
| DMI | Mask/DBI/parity 角色 | 角色配错、scoreboard 未解码 |
| RDQS | 前导/后导、gate、Enhanced 模式 | gate 偏、后导被截断 |
| Bank 状态 | ACT/PRE/AP/REF 后的状态 | 非法状态命令、行状态丢失 |
| ODT | 目标/非目标 Rank 的开关 | 多 Rank 争用、NT-ODT 过晚 |

这张表可以和上面的波形图对照使用：先按行找信号，再按列找异常。真正调试时，不要一次打开所有信号，先看 CS/CA 确认命令，再看 DQ/RDQS 确认数据窗口，最后看 Bank/ODT 确认状态和终端。信号越多，越容易被无关的跳变带偏。

这三层里，命令层最容易在波形上直接看出来，数据层最容易被 DBI/ECC/Mask 干扰，状态层则最容易被“多等几拍”掩盖。建议把这张图和第五、六、七节对照着看：第五节解释 Bank 什么时候能开、什么时候能关；第六节解释 RD/WR 的数据为什么晚到；第七节解释这些延迟和窗口是怎么训练出来的。三者合起来，才是一条完整访问的全貌。

## 十五、总结

LPDDR5 验证的核心，可以概括为四句话：

- 先理解协议状态，再谈数据比对。命令、Bank、刷新、低功耗和训练都有自己的状态机，数据正确不代表协议正确。
- 开行是读写的起点。ACT/PRE 决定了 tRCD、tRP、tRAS、tRC、tRRD、tFAW 这些约束，行命中、行缺失和 Bank 冲突的代价完全不同；只看“读回数据对不对”会漏掉大量状态和性能问题。
- 读和写要分开看。读有 RL、RDQS、read gate、Vref(DQ)，写有 WL、DMI、ODT、tWR/tWTR；DBI、Mask、Link ECC 还会改变总线上看到的数据。scoreboard 应该在事务层比较逻辑数据，而不是直接比引脚。
- 训练不是可选项。CBT、WCK2CK leveling、DCA/DCM、Read gate、Read/Write DQ 训练共同决定了高速下有没有可用的眼图。bypass 可以用来加速调试，但不能替代完整初始化回归。

先用真实 part number 和时序，再做随机化。VIP 的检查器依赖配置，配置不对，覆盖率再高也没有意义。

Synopsys SVT VIP 提供了比较完整的 LPDDR5 memory model、协议检查、时序检查、覆盖率、后门访问和 Verdi 调试能力。把它集成到 UVM 环境里并不复杂，难点在于配置和场景设计。建议从 example 出发，先做一个小而完整的读写闭环，再逐步加入训练、刷新、低功耗和 ECC。每加入一个特性，都问自己三个问题：它改变了什么状态？它引入了什么时序？它应该被什么覆盖点覆盖？把这三个问题回答清楚，LPDDR5 验证就不会只是“把 VIP 接上跑一跑”，而是变成一套可解释、可复用、可收敛的验证方法。
