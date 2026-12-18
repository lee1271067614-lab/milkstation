/* 濠殿喗绻愮粻鎴濃枍閹烘鏅繛?7 闂佹椿鍙庨崢鐓庣暦鏉堚斁鍋撻柅娑樺珟闁?   闂佸憡绋掗崹婵嬫嚈閹达附鍋?hitscan闂佹寧绋戦悧鍡楃暤閸℃稑绫嶉悹楦挎濞堝摜绱掗幆褍鐨＄紒杈ㄥ哺閺佸秴鐣濋埀顒佺珶閹烘鏋侀柛顐ゅ枑绗?濠电姵娲橀弻銊╁吹椤撱垹绾ч柕澹嫮鏆?闂佺偨鍎查弻锟犲焵椤掍焦顥嗙紒缁樼墵瀵即顢涘☉姗嗘殹闂佸搫鐗嗛ˇ閬嶆偟閻㈢绠柍?FPS 闂佹眹鍔岀€氼剚绂掑☉妯锋灃闁哄洦菤閸? */
import * as THREE from 'three';
import { FEEL } from './config.js';
import * as audio from './audio.js';

export class Weapon {
  constructor(camera, scene, targets, onHit, onKill, spec) {
    /* 每把枪带自己的 spec：弹匣/备弹/射速/伤害/换弹时长/模型样式。
       不传就用全局 FEEL，等于现在的 K-7。 */
    this.spec = Object.assign({}, FEEL, spec || {});
    this.name = this.spec.name || 'K-7 卡宾枪';
    this.auto = this.spec.auto !== false;
    this.camera = camera;
    this.scene = scene;
    this.targets = targets;
    this.onHit = onHit;
    this.onKill = onKill;

    this.ammo = this.spec.magSize;
    this.reserve = this.spec.reserveAmmo;
    this.reloading = false;
    this.reloadEndAt = 0;

    this.lastShotAt = -1e9;
    this.spread = FEEL.spreadHipBase;
    this.fireHeld = false;
    this.shotInBurst = 0;
    this.lastReleaseAt = -1e9;

    /* 闂佽桨绀佹總鏂啃ф径灞藉闁煎鍊楅崺鐘绘煟?main 濠电偛顦崝宀勫矗閸℃稒鏅柛褏銇朼pon 婵炴垶鎸哥粔鏉戭嚕娴犲瑙﹂柟瀛樼矌鐠愨晠鎮?enemies 濠碘槅鍨埀顒冩珪閸嬨儵鏌?*/
    this.enemies = null;

    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = this.spec.rangeMax;

    /* ---------- 闂佸搫顑愭禍婵婂暞闂佹寧绋掗懝楣冨吹閹寸偞濯撮柡鍥ㄦ皑缁夊ジ鏌熼悿顖氼棈妞ゃ儱锕弫宥囦沪閹呮Ц闂侀潻璐熼崝搴∶规径鎰珘閺夌偞澹嗛悷?----------
       K-7 闂佸憡銇涢埀顒佸墯閸熷酣鏌＄€ｅ吀绨芥繛鍫熷灦濞煎繘濡搁妸褎顫氶柟鑹版彧缁犳挸顭囬浣衡枖濠㈣泛顦伴钘壝瑰鍐惧劀缂佸彉鍗冲褰掑箰鎼达絼绮寸紓?+ 闂佺儵鏅涢顓㈡偟濞戞﹩鍤曢柣鐔告緲閻?+ 婵炴垶鎸撮崑鎾绘煛婢跺棌鍋撻幇浣告闁哄鍋戦崝濠囧焵?       婵炴垶鏌ㄩ鍛櫠閻樼粯鍎嶉柛鏇ㄥ幖椤ｅジ鏌￠崼顐㈠鐟滄妸鍥у珘?闂佸搫鐗嗛幖顐や焊?闂侀潻绠戝Λ娑㈩敇?闁诲繐绻愮换鎴﹀蓟閻旂厧閿?闂佹寧绋戦懟顖氾耿椤忓棔娌煫鍥ㄦ尵椤斿骸鈽夐幘绛瑰姛婵犫偓閸涱垱灏庨梺鍨儐闂勫秹鏌涘鍛缂佹梹鎸抽獮搴㈢節閸愮偓小闁诲孩绋掗崝褏妲?       闂佸湱顣介崑鎾趁归悩顔煎姤缂佺粯鐗犻弻灞界暆閸忣垰顦伴‖鍥箛椤撶姳绮撮梺鐟扮仛鑿ч柍褜鍏涚粈渚€顢氭潏銊﹀闁靛绲洪崑鎾存媴缁嬫寧鐝梺鍝勫閸犲棝鍩€椤戣法鍔嶅鐟邦儔瀵敻鎮滃Ο鐩掓垿鏌涢敃鈧悧鍡涘箯娴兼潙绀嗛柛鈩冿供閸炵晫鈧鍠氶幊鎾朵焊閸儲鏅€光偓閸愭儳鏁ら柣搴ｆ嚀閸熲晝绮╅幘顔藉剳闁稿繐鍚嬬瑧闂佸搫顑愭禍妤呭焵?*/
    const isPistol = this.spec.model === 'pistol';
    this.rig = new THREE.Group();
    this.rig.position.set(isPistol ? 0.185 : 0.215, isPistol ? -0.185 : -0.20, isPistol ? -0.50 : -0.58);
    this.rig.scale.setScalar(isPistol ? 0.80 : 0.74);
    camera.add(this.rig);

    const matBody = new THREE.MeshStandardMaterial({ color: 0x59636e, roughness: 0.44, metalness: 0.70 });
    const matDark = new THREE.MeshStandardMaterial({ color: 0x232a31, roughness: 0.62, metalness: 0.4 });
    const matPoly = new THREE.MeshStandardMaterial({ color: 0x33393f, roughness: 0.85, metalness: 0.05 });
    const matAccent = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.4, metalness: 0.4, emissive: 0x4a3408, emissiveIntensity: 0.5 });

    // 机匣：枪的主体，决定这一把的体量
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.09, 0.30), matBody);
    receiver.position.set(0, 0, 0);
    this.rig.add(receiver);

    /* 机匣细节（用户 2026-11-10："开镜后的枪械镜头质量也不高，最好模仿使命召唤"）
       开镜时相机贴到枪身前面，视野里只剩一大块浅色长方体 —— 缺的是**正面信息**：
       抛壳口、拉机柄、导轨齿。这些都是一两厘米的小件，但开镜时正落在画面中央，
       是"这东西是把枪"的全部依据。全部挂在 receiver 下：pistol 分支会缩 receiver 的 z，
       子节点自动跟随（挂在 rig 上就会在短枪上错位）。 */
    const ejection = new THREE.Mesh(new THREE.BoxGeometry(0.021, 0.032, 0.058), matDark);
    ejection.position.set(0.030, 0.008, 0.018);
    receiver.add(ejection);
    const chargingHandle = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.011, 0.054), matDark);
    chargingHandle.position.set(-0.026, 0.030, 0.034);
    receiver.add(chargingHandle);
    /* 导轨齿：8 道。手枪分支里整组隐藏（手枪没有这条长导轨） */
    this.railTeeth = [];
    for (let i = 0; i < 8; i += 1) {
      const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.006, 0.010), matDark);
      tooth.position.set(0, 0.059, -0.112 + i * 0.030);
      this.rig.add(tooth);
      this.railTeeth.push(tooth);
    }
    /* 机匣尾部面板：开镜时这一面正对相机。纯色长方体在窄 FOV 下读起来像"一根柱子"，
       加一块深色面板 + 一道横向凸脊，机匣立刻有"后盖 / 缓冲垫"的结构。 */
    const tailPanel = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.072, 0.007), matDark);
    tailPanel.position.set(0, 0, 0.152);
    receiver.add(tailPanel);
    const tailRidge = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.013, 0.012), matPoly);
    tailRidge.position.set(0, -0.034, 0.148);
    receiver.add(tailRidge);

    // 上机匣导轨：一条窄脊，让侧影不是方盒子
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.012, 0.26), matDark);
    rail.position.set(0, 0.050, -0.01);
    this.rig.add(rail);

    // 闂佸搫顑愭禍婵囨櫠椤撱垺鏅慨姗嗗墯閸婂鏌涘顒勵€楁繛鍡愬灪鐎靛ジ妫冮埡鍐槷闁荤喐鐟ュΛ娑㈠吹鎼淬垺濯存繛鍡楃箰鐢劑姊洪幓鎺旂劮闁稿繑锕㈤幆鍥┾偓锝庝簻閻?闂佸吋绁撮弲鐐哄船閵婏负浜滈柛鎾茬劍缁茶鈽夐幘瀵哥煄闁?
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.072, 0.17), matPoly);
    stock.position.set(0, -0.008, 0.225);
    this.rig.add(stock);
    const stockPad = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.082, 0.022), matDark);
    stockPad.position.set(0, -0.008, 0.315);
    this.rig.add(stockPad);

    // 枪管 + 消焰器（枪口锚点跟着这一组走）
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.26, 12), matDark);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.008, -0.27);
    this.rig.add(barrel);
    const muzzleBrake = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.016, 0.045, 12), matBody);
    muzzleBrake.rotation.x = Math.PI / 2;
    muzzleBrake.position.set(0, 0.008, -0.40);
    this.rig.add(muzzleBrake);

    /* 闂佸搫顑愭禍婊嗐亹濞戙垺鐓ユ慨妯哄船娴狀垶鏌ㄥ☉娆戭暡婵炲弶妞藉畷妤佸緞婵犲啫顏梺璇叉禋閸嬪嫰宕㈠鍫熷剭闁告洦鍘介崺鍌炴倵閸︻厼浠╅柟鐧哥秮閹瑩鎯傞崫銉ь槷闁荤姾娅ｉ崰鎾愁焽?rig 闂佹眹鍔岀€氼剚鎱ㄩ埡鍛仺閻犱礁纾遍悹褍鍢叉慨?*/
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0, 0.008, -0.42);
    this.rig.add(this.muzzle);

    // 闂佺缈伴崐鏍э耿椤忓牊鏅慨姗嗗幘濡茬兘鏌￠崼婵囨儓閻忓繐鐗撻幃楣冨Ψ瑜忛惌搴ㄦ煥濞戞ê顨欑紒妤€鍊垮Λ鍐閳ユ剚鍤欐繛鎴炴尭椤︽澘顭囬鐐叉瀬闁挎繂娲ら崝鐗堜繆閸欏鐏紒杈ㄧ懇閹粙濡歌閻酣姊婚埀顒勫箰鎼达絿鐣抽梺鑹邦潐瑜板啫顭囬埄鍐浄闁挎繂妫欑粋宀勬煟椤忓棗鏋戦悗鍨絻鐓ら柣鎴濇川缁€澶愭煟椤忓啰绐旀繛闂村嵆瀵偆鏁剧
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.058, 0.21), matPoly);
    handguard.position.set(0, 0.000, -0.225);
    this.rig.add(handguard);
    for (let i = 0; i < 3; i += 1) {
      for (const sx of [-1, 1]) {
        const slot = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.030, 0.042), matDark);
        slot.position.set(sx * 0.029, -0.002, -0.175 - i * 0.055);
        this.rig.add(slot);
      }
    }

    // 閻庢鍠氶幊鎾朵焊閸儲鏅慨姗嗗亯閳峰牊绻涢崼銏℃毈闁轰礁锕ラ幏鍛吋閸涱厾绉鹃柣鐘欏洦鏁辨繛鑲╂暬閺佸秴鐣濋崘鎯ф婵?闂佸搫鐗嗛ˇ顖涙叏椤掍焦鍎熼柨鏃傚亾閻ｉ亶鏌ｉ埡鍌涚稇闁兼潙锕畷?
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.13, 0.058), matDark);
    mag.position.set(0, -0.105, -0.015);
    mag.rotation.x = 0.10;
    this.rig.add(mag);
    const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.025, 0.062), matPoly);
    magBase.position.set(0, -0.172, -0.028);
    magBase.rotation.x = 0.16;
    this.rig.add(magBase);
    this.magMesh = mag;
    this.magBase = mag.position.clone();
    /* 弹匣底板也是独立 mesh —— 上一版只让弹匣本体跟着换弹曲线走，
       底板留在原地：换弹时看起来就是"弹匣掉了、弹匣底板还挂在枪身上"，
       用户 2026-11-10 报的"开镜时弹夹和枪分开"就是这个（开镜会放大这个错位）。
       两块必须用同一条曲线。 */
    this.magBottom = magBase;
    this.magBottomBase = magBase.position.clone();

    // 握把：向后倾，方便读成"手能握住"的角度
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.105, 0.048), matPoly);
    grip.position.set(0, -0.088, 0.108);
    grip.rotation.x = -0.30;
    this.rig.add(grip);

    // 扳机护圈：半环。这个尺度下它最能让人读出"这是枪"
    const guard = new THREE.Mesh(
      new THREE.TorusGeometry(0.021, 0.0042, 6, 12, Math.PI * 1.15),
      matDark
    );
    guard.rotation.set(Math.PI / 2, 0, 0);
    guard.position.set(0, -0.058, 0.030);
    this.rig.add(guard);

    // 光学瞄具：底座 + 镜筒 + 琥珀色光点
    const sightBase = new THREE.Mesh(new THREE.BoxGeometry(0.030, 0.018, 0.09), matDark);
    sightBase.position.set(0, 0.058, -0.02);
    this.rig.add(sightBase);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.017, 0.0045, 6, 14), matDark);
    /* TorusGeometry 婵帗绋掗…鍫ヮ敇婵犳艾绀傚璺猴攻缁犳垿鎮樿箛姘跺摵婵犫偓?+Z闂佹寧绋戦張顒勵敆濠婂嫮闄勯柤鎭掑劜绗?婵炲濮存鎼佸箖濡ゅ懏顥堥柕蹇嬪灪缁犳瑩寮堕埡鍌溾槈妤?闂佹眹鍔岀€氼參寮婚悢鐓庤Е闁规惌鍨崇粈?       闁哄鏅滈悷鈺呭闯闁垮鈻旂€广儱鐗嗛崢鎾煕閹邦剛啸婵?y 闂佺偨鍎查弻锟犲焵?闁哄鍎愰崗娑氳姳閿涘嫪鐒婇柛妤冨仜缂嶄線鏌熺€涙ê濮冪紒顔惧У缁楃喕顦规繛闂村嵆閹洨鈧絺鏅濋鍗炩槈閹垮啩绨界紒顔肩箲濞煎繘鎯傞崫銉ь槷閻庢鍠掗崑鎾绘⒒閳ь剙顭ㄩ崟顒夋Н闂佹椿浜滈鍕箔婢舵劕绀嗛柟娈垮枛缁犳岸鏌?*/
    ring.position.set(0, 0.078, -0.02);
    this.rig.add(ring);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0055, 10, 8), matAccent);
    dot.position.set(0, 0.078, -0.02);
    this.rig.add(dot);
    /* 镜筒：只有一圈 torus 时，开镜看不出"这是个红点镜"，只是一圈铁丝。
       加一段内外壁短管 + 一片深色后壁，开镜瞬间才读得出"我正在透过瞄具看"。 */
    const tubeOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.022, 0.066, 14, 1, true), matDark
    );
    tubeOuter.rotation.x = Math.PI / 2;
    tubeOuter.position.set(0, 0.078, -0.020);
    this.rig.add(tubeOuter);
    const tubeLens = new THREE.Mesh(
      new THREE.CircleGeometry(0.019, 18),
      new THREE.MeshBasicMaterial({ color: 0x0b1014, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
    );
    tubeLens.position.set(0, 0.078, -0.050);
    this.rig.add(tubeLens);

    // 前准星柱：腰射时的视觉参照
    const frontPost = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.020, 0.006), matDark);
    frontPost.position.set(0, 0.038, -0.325);
    this.rig.add(frontPost);

    /* ---------- 閻庡綊娼婚梽鍕櫠濠婂牊鏅柛顐ゅ枎缂嶆垿鏌熼煬鎻掆偓鏍э耿椤忓牊鍎嶉柛鏇ㄥ灠娴滄繈鏌涘▎妯规倣缂?----------
       濠电偛澶囬崜婵嗭耿娓氣偓楠炲秶鈧綆鍓氶悾閬嶆煙楠炲灝鐏╅柤鏉戯躬瀹曪綁顢旈崨顔э箑鈽夐幘顖氫壕闂佺娉涢敃銉╂倶濞嗘挻鍤婃い蹇撳缁犳帡鏌熼幆鏉啃撻柟顔界懇婵″瓨绗熼惃涓?闂佹眹鍔岀€氼厼鐣烽幓鎺濆殨閻熸瑥瀚俊鎶芥煛閸繍妲风紒鏃€鎸冲畷鈩冪節閸愨晠妾烽梺?闂佸綊娼ч鍥€栭崶褜鍤曢柍褜鍓熼獮搴ㄥΧ閸℃鍚?闂?闂佸湱鏅…鍫ュ春鐏炵瓔鍤曢柣鐔告緲閻?闂?闁荤喍绀侀幊搴∶洪弽顓炲偍?闂?       闁哄鏅滈悷鈺呭闯閻戣姤鍋ㄩ柕濞垮€楅閬嶆煛瀹ュ懏璐￠柣锝嗙箞瀹曠娀寮借椤ゅ懘鏌?+ 婵炴垶鎸撮崑鎾绘煕濞嗘ü绨煎褎绮撻弫宥囦沪閹冪哎閻庢鍠涢～澶婎渻閸岀偛鏋侀悗闈涙憸閻绱掓径搴殭濠殿喒鏅犻弫宥囦沪娴犲灏欓梺鍝勫暞閸庡ジ宕氬☉銏犳嵍闁靛绠戣闂佸搫鐗勯崝瀣箔閸涙潙妫樻鐐茬氨閸?*/
    const matGlove = new THREE.MeshStandardMaterial({ color: 0x23292f, roughness: 0.82, metalness: 0.08 });
    this.leftGrip = new THREE.Group();
    this.leftGrip.position.set(-0.012, -0.072, -0.215);
    const foreArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.027, 0.15, 3, 7), matGlove);
    foreArm.rotation.set(0.6, 0, 0.22);
    foreArm.position.set(-0.035, -0.035, 0.07);
    foreArm.castShadow = true;
    this.leftGrip.add(foreArm);
    const leftHand = new THREE.Mesh(new THREE.SphereGeometry(0.049, 12, 10), matGlove);
    leftHand.scale.set(1.0, 0.92, 1.15);
    leftHand.castShadow = true;
    this.leftGrip.add(leftHand);
    this.rig.add(this.leftGrip);
    this.leftGripBase = this.leftGrip.position.clone();
    /* 闂佸湱鏅…鍫ユ嚇婵犲洤绀岄柨婵嗘椤ρ囨煙闂堟侗鍎戞繛鍫熷灦閹峰懎顓奸崶鈺傜€梺鎸庣☉濠巩g 闁诲繒鍋愰崑鎾绘⒑椤斿搫濡兼繛鍏碱殜瀵粙宕舵搴ｎ槷閻庢鍠氶幊鎾朵焊閸喓顩查柡鍥ュ灪椤庡秹寮堕埡鍌氱厐缂?*/
    this.leftGripMag = new THREE.Vector3(0.015, -0.165, -0.035);

    /* 手枪：把长枪的零件收短、去掉枪托，读成一把短枪 */
    if (isPistol) {
      receiver.scale.z = 0.55;
      this.magMesh.scale.y = 0.72;
      stock.visible = false;
      stockPad.visible = false;
      handguard.scale.z = 0.42;
      handguard.position.z = -0.105;
      barrel.scale.y = 0.42;
      barrel.position.z = -0.135;
      muzzleBrake.visible = false;
      rail.scale.z = 0.5;
      this.muzzle.position.z = -0.20;
      /* 手枪没有这条长导轨：导轨齿整组隐藏（否则短枪上会伸出一排"浮空牙齿"） */
      for (const t of this.railTeeth) t.visible = false;
    }

    this.baseRigPos = this.rig.position.clone();
    /* 閻庢鍠掗崑鎾绘⒒閳ь剙顭ㄩ埀顒傜礊閸涘瓨鏅慨妯垮煐濞堟柨顭块崜渚囨妞?缂備礁鐭侀崕鑽ゆ崲?闂佹椿鍓欑€氼剟宕ｉ崸妤佸剳閻庯綆浜滃В澶愭煕濡湱涓茬紒杈ㄧ箞楠炲秹鍩€椤掍胶顩烽柕澶涢檮濞堝鏌熺捄鐚存敾闁诲繑鐟ㄧ粻娑㈠川濞ｎ兘鍋撹箛鎿冨殫闁逞屽墴瀹曟粌顓奸崱妤勫悅闂侀潧妫旂粈浣烘濮橆厾鈻旈悗锝庝簻缁旈箖鏌?       婵炴垶鏌ㄩ鍛櫠?adsRigPos.z 闂佸憡鐟禍婊堝春?-0.44闂佹寧绋戦張顒€鈹冮埀顒勬煕閺嶇數绉柕鍡楋躬濡啴濮€閻樺弶顓绘繛鎴炴煥濮橈箓宕氬☉銏″創闁逞屽墴閹虫﹢妫冮埡鍐槷闁诲繒鍋涚换鎰不闁垮鈻旈悗锝庝簻绾惧綊姊洪鍝勫妞ゎ偓闄勭粙澶愬焵椤掍礁绶炵憸宥咁焽閿熺姵鍊堕柣妤€鐗婄欢鑼磼椤栨熬姊楃紓宥呮喘婵?*/
    /* ADS 机位（用户 2026-11-10："开镜后镜头质量不高"）：
       原来 y=-0.058 让机匣顶面正好压在准星下方，开镜后屏幕中央一大块浅灰方块。
       y 再压到 -0.085、z 退到 -0.62：枪身更多移出视野下沿，只剩瞄具与机匣前沿，
       这才是 CoD 那种"瞄具在中心、枪身往下延伸"的构图。 */
    this.adsRigPos = new THREE.Vector3(0, -0.085, -0.62);

    /* ---------- 闂佸搫顑愭禍婊嗐亹濞戙垺鍊舵い鎰╁灩鐢?---------- */
    this.flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffd37a, transparent: true, opacity: 0, depthWrite: false })
    );
    this.flash.position.set(0, 0, 0);
    this.muzzle.add(this.flash);

    this.flashLight = new THREE.PointLight(0xffc46a, 0, 9, 2);
    this.flashLight.position.set(0.24, -0.16, -0.9);
    camera.add(this.flashLight);

    /* 闁荤喐鐟ュΛ妤€霉濡吋鍋橀柕澶堝劚鐢劑鏌ㄥ☉娆掑鐟滄妸鍥ㄥ亗鐟滃酣鎮樺▎寰喖鏁撻悩鎰佲偓宥夊级閳哄倸鐓€缂佽鲸绻堥弻鍡涘垂椤旂厧璧嬬紓浣诡殢閸忔稓绮╃€涙顩查柧蹇撳ⅲ閻愬樊娼伴柨鏇楀亾婵炲懏甯″畷锝呂熺拠鑼海缂備胶铏庨崹鍓佸垝閿曞倸绀堟い蹇撳椤ㄦ盯鏌?       閻庢鍠栭幖顐も偓?14 婵炴潙鍚嬫穱娲敊閳?0.3m 婵犮垼鍩栭悧婊冣枔閹达箑瀚夐柛婵嗗閻ㄣ儵鏌ｉ埡浣烘憼閻㈩垰鐡ㄥ濠氬炊閵婏妇锛熼梺鐟扮摠閸旀宕欐禒瀣剬闁兼亽鍎查悡娆撴煕瑜庨〃鎰濞嗘垟鍋撻崷顓炰沪缂佷焦鎸抽獮瀣敂閸曨剛顩梻浣瑰絻閺堫剟鎮樺▎鎾崇＝闊洦姊诲楣冩偣閹邦厽缍戞繛瀛橈耿閹啴宕熼鐕佷槐闂佺儵鏅滅敮鎺楁偤濞嗘挻鏅鑸电〒缁€?       闂佸湱顣介崑鎾趁归悩顔煎姎閻㈩垰娲畷?3 闂佺妫勫Λ妤呮煢閳哄懏鏅慨姗嗗墻濡绢噣鏌ｉ鍕靛剰闁搞値鍙冮弻宀勫箣濠靛牊鍓戦梺姹囧妼鐎氼剟宕版惔銊﹀殞闁哄被鍎宠ぐ顖炴煕韫囨搩妾х紒杈ㄧ箞瀹曪綁宕煎鍛喒婵炴潙鍚嬪銊╁磿閹惰棄绠冲璺侯儐椤牠鏌￠崱姗嗘當闁活亝婢橀埢搴㈠箠闁?*/
    const viewLight = new THREE.PointLight(0xc8def2, 5.0, 2.0, 2);
    viewLight.position.set(0.34, 0.16, 0.24);
    camera.add(viewLight);

    /* ---------- 闂佸搫娲ら崯鍧楀储濠婂喚鍤曢悷娆忓濞?---------- */
    this.tracers = [];
    const tracerGeo = new THREE.CylinderGeometry(0.006, 0.006, 1, 5, 1, true);
    const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffe9b0, transparent: true, opacity: 0.85, depthWrite: false });
    for (let i = 0; i < 12; i += 1) {
      const t = new THREE.Mesh(tracerGeo, tracerMat.clone());
      t.visible = false;
      t.userData.ttl = 0;
      scene.add(t);
      this.tracers.push(t);
    }

    /* ---------- 闁告稒鍨濋懙鎴︽倶椤愩儱小婵?---------- */
    this.sparks = [];
    const sparkGeo = new THREE.SphereGeometry(0.028, 6, 5);
    for (let i = 0; i < 24; i += 1) {
      const s = new THREE.Mesh(sparkGeo, new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0 }));
      s.visible = false;
      s.userData.ttl = 0;
      s.userData.vel = new THREE.Vector3();
      scene.add(s);
      this.sparks.push(s);
    }
  }

  get adsBlend() { return this.player ? this.player.adsBlend : 0; }

  bindPlayer(player) { this.player = player; }

  /**
   * 鎹㈠脊鍔ㄤ綔鏇茬嚎锛氱収 CoD 鐨勫洓鎷嶏紝浣嗘瘡鏍硅酱鏈夎嚜宸辩殑鏃堕棿绐椼€?   * 鍏抽敭鏀瑰姩锛堝鐓ф棫鐗堬級锛?   *  1) 涓嶅啀"涓€涓潈閲嶉┍鍔ㄦ墍鏈夎酱"鈥斺€旀灙鍏堣捣鎵嬫€ュ帇銆佸脊鍖ｆ粸鍚?40ms 鎵嶈劚鍑恒€佹媺鏍撴渶鍚庢墠鍔紱
   *  2) 鑴卞專鐢?eIn锛堝姞閫熶笅鍧狅級锛屾彃鍖ｇ敤 eBack锛堣繃鍐插洖寮癸級骞跺彔涓€娆¤“鍑忔姈鍔ㄥ綋"鍗℃墸鍜綇"锛?   *  3) 鎷夋爴鏄暣浣撳墠鍐蹭竴娆★紝涓嶆槸鍘熷湴姝ｅ鸡鎶栵紱
   *  4) 宸︽墜绂诲紑鎶ゆ湪 鈫?鎽稿脊鍖ｄ簳 鈫?閫佸洖锛屾粸鍚庢灙 40ms銆?   * 鍏ㄩ儴鏄椂闂村弬鏁扮殑绾嚱鏁帮紝鎺夊抚涔熶笉浼氬崱浣忓Э鎬併€?   */
  reloadPose(nowMs) {
    const zero = {
      x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0,
      magY: 0, magZ: 0, magRot: 0, magVisible: true,
      hipX: this.leftGripBase.x, hipY: this.leftGripBase.y, hipZ: this.leftGripBase.z
    };
    if (!this.reloading) return zero;

    const total = Math.max(1, this.reloadEndAt - (this.reloadStartAt || this.reloadEndAt - (this.reloadDur || FEEL.reloadMs)));
    const p = Math.min(1, Math.max(0, (nowMs - this.reloadStartAt) / total));
    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    const eIn = (t) => t * t;
    const eOut = (t) => 1 - Math.pow(1 - t, 3);
    /* 鎻掑專鍥炲脊锛歝 瓒婂ぇ瓒?寮?锛?.2 鏄墜瑁呯‖鐗╃殑甯歌杩囧啿閲?*/
    const eBack = (t) => {
      const c = 2.2;
      const u = t - 1;
      return 1 + (c + 1) * u * u * u + c * u * u;
    };
    const seg = (a, b, fn) => {
      const t = clamp01((p - a) / (b - a));
      return fn ? fn(t) : t;
    };

    /* 鎹㈠脊鏈熼棿绂佹寮€闀滐紙main.js 浼氳杩欎釜鏍囪锛?*/
    this.reloadBlocksAds = true;

    /* ---- 鏋韩锛氳捣鎵?0.06-0.16 鎬ュ帇锛屼富鍘?0.16-0.26 缂撳埌鐐癸紝0.72-0.90 鍥炰綅 ---- */
    const downA = seg(0.06, 0.16, eIn);
    const downB = seg(0.16, 0.26, eOut);
    const downW = downA * 0.35 + downB * 0.65;
    const upW = seg(0.72, 0.90, eOut);
    /* 开镜换弹（ADS reload）：把枪的压低/侧甩量按开镜程度衰减到 45%。
       我们做不到 COD 那种"枪一毫米不离靶"——弹匣必须从画面外进来、手要够到弹匣井——
       但 55% 的压下量已经足够读出"在忙活换弹"，同时准星基本留在敌人身上。
       开镜 0% 时完全走原曲线，腰射换弹的手感一个字没变。 */
    const adsDamp = 1 - 0.55 * (this.adsBlend || 0);
    const tilt = downW * (1 - upW) * adsDamp;

    let y = -0.100 * tilt;
    let z = 0.058 * tilt;
    let rx = -0.27 * tilt;
    let rz = 0.37 * tilt;
    let ry = -0.145 * tilt;

    /* ---- 寮瑰專锛?.26 璧疯劚鍑猴紙婊炲悗鏋?40ms锛夛紝0.52-0.70 鎻掑叆骞跺洖寮?---- */
    let magY = 0;
    let magRot = 0;
    let magVisible = true;
    if (p >= 0.26 && p < 0.40) {
      const t = eIn(seg(0.26, 0.40));
      magY = -0.44 * t;
      magRot = 0.95 * t;
      magVisible = t < 0.86;
    } else if (p >= 0.40 && p < 0.52) {
      magY = -0.44;
      magRot = 0.95;
      magVisible = false;
    } else if (p >= 0.52 && p < 0.72) {
      /* 双接触：先“碰井口”慢速贴上去，停一下，再一掌拍进去。
         一次滑入是没有重量感的，CoD 的“咔哒”来自两次碰撞。 */
      const contact = seg(0.52, 0.585, eOut);
      const pause = seg(0.585, 0.615);
      const seat = eBack(seg(0.615, 0.72));
      if (p < 0.585) {
        magY = -0.34 * (1 - contact * 0.82);
        magRot = 0.70 * (1 - contact * 0.82);
        magVisible = true;
      } else if (p < 0.615) {
        magY = -0.0612 * (1 - pause * 0.06);
        magRot = 0.126 * (1 - pause * 0.06);
        magVisible = true;
      } else {
        magY = -0.058 * (1 - seat);
        magRot = 0.118 * (1 - seat);
        magVisible = true;
        const lock = clamp01((p - 0.69) / 0.06);
        if (lock > 0 && lock < 1) {
          const damp = 1 - lock;
          y += Math.sin(lock * Math.PI * 4) * 0.0075 * damp;
          z += Math.sin(lock * Math.PI * 4 + 1.1) * 0.010 * damp;
        }
      }
    } else if (p >= 0.72) {
      magY = 0;
      magRot = 0;
    }

    /* ---- 鎷夋爴锛?.90-1.0 涓€娆″墠鍐诧紙鏋韩寰€鍚?+z 鍐嶅洖锛夛紝涓嶆槸鍘熷湴鎶?---- */
    const bolt = this.reloadHasBolt ? Math.sin(seg(0.90, 1.0) * Math.PI) : 0;   // 战术换弹不拉栓
    z += bolt * 0.034;
    rx += bolt * 0.05;

    /* ---- 宸︽墜锛氭粸鍚庢灙 40ms 绂诲紑鎶ゆ湪锛屾懜鍒板脊鍖ｄ簳锛?.68 鍚庨€佸洖 ---- */
    const toMag = eOut(seg(0.14, 0.32)) * (1 - eOut(seg(0.68, 0.84)));
    const hipX = this.leftGripBase.x + (this.leftGripMag.x - this.leftGripBase.x) * toMag;
    const hipY = this.leftGripBase.y + (this.leftGripMag.y - this.leftGripBase.y) * toMag;
    const hipZ = this.leftGripBase.z + (this.leftGripMag.z - this.leftGripBase.z) * toMag;

    return { x: 0, y, z, rx, ry, rz, magY, magZ: 0, magRot, magVisible, hipX, hipY, hipZ };
  }

  /**
   * 重开一局时把枪恢复到出厂状态。
   * 以前 main.js 里写的是 `weapon.resetAll && weapon.resetAll()` —— 这个方法根本不存在，
   * 于是永远静默跳过：玩家弹尽阵亡后点"再来一局"，新一局带着 0 备弹和空的弹匣开局。
   */
  resetAll() {
    this.ammo = this.spec.magSize;
    this.reserve = this.spec.reserveAmmo;
    this.reloading = false;
    this.reloadSettled = false;
    this.reloadHasBolt = false;
    this.reloadStartAt = 0;
    this.reloadEndAt = 0;
    this.lastShotAt = -1e9;
    this.shotInBurst = 0;
    this.spread = 0;
    this.flash.material.opacity = 0;
    if (this.flashLight) this.flashLight.intensity = 0;
    if (this.magMesh) {
      this.magMesh.visible = true;
      this.magMesh.position.y = 0;
      this.magMesh.rotation.z = 0;
    }
    if (this.rig) {
      this.rig.position.set(0, 0, 0);
      this.rig.rotation.set(0, 0, 0);
    }
  }

  startReload(nowMs) {
    if (this.reloading) return false;
    if (this.ammo >= this.spec.magSize) return false;
    if (this.reserve <= 0) return false;
    this.reloading = true;
    this.reloadStartAt = nowMs;
    /* 空仓换弹多一次拉栓：CoD 的重量感有一部分来自「打空了要多花时间」这件事本身 */
    this.reloadHasBolt = this.ammo === 0;
    this.reloadSettled = false;
    this.reloadDur = this.reloadHasBolt ? this.spec.reloadMsEmpty : this.spec.reloadMs;
    this.reloadEndAt = nowMs + this.reloadDur;
    /* 左手先离开护木，右边交给动画曲线 */
    this.leftGripUsed = true;
    audio.reload();
    return true;
  }

  /* 只结算弹药，不动动画状态：CoD 在"弹匣锁上"那一刻弹药就到账，
     后面的拉栓是余量，可以被开火/冲刺打断。 */
  refillAmmo() {
    const need = this.spec.magSize - this.ammo;
    const take = Math.min(need, this.reserve);
    this.ammo += take;
    this.reserve -= take;
    return take;
  }

  finishReload() {
    this.refillAmmo();
    this.reloading = false;
    this.reloadSettled = false;
  }

  /** 濠殿噯绲界换鎰板箮濮樿鲸瀚柛鎰典簼閺嗗繘鏌曢崱鏇炴寘iring = 闂佸搫瀚烽崹浼村箚娓氣偓楠炴劖寰勬径宀€肖閻庢喒鍋撻柣?*/
  update(dt, dtMs, nowMs, firing, wantAds) {
    const p = this.player;
    if (!p) return;

    /* ---- 閻庢鍠掗崑鎾绘⒒閳ь剙顭ㄩ崟顔锯敍闂?---- */
    /* CoD 的 ADS reload：换弹期间不强行退出开镜。
       COD:MW 动画总监 Mark Grigsby 的原话是 "if you reload, it stays on the target,
       so you can stay in the battle" —— 之前的老做法是枪甩到一边、玩家丢了目标。
       我们照着改：adsTarget 不再看 this.reloading；换弹动作本身仍然压低枪身
       （见 reloadPose 里的 adsDamp），只是不再把玩家的视野和准星一起收走。
       滑铲仍然强制退镜 —— 那是身体姿态，不是换弹。 */
    const adsTarget = (wantAds && !p.isSliding) ? 1 : 0;
    const adsRate = dtMs / FEEL.adsTimeMs;
    const wasAds = p.adsBlend > 0.5;
    const nowAdsTarget = adsTarget > 0.5;
    if (nowAdsTarget && !wasAds) audio.adsIn();
    if (!nowAdsTarget && wasAds) audio.adsOut();
    if (adsTarget > 0.5) {
      p.adsBlend = Math.min(1, p.adsBlend + adsRate);
    } else {
      p.adsBlend = Math.max(0, p.adsBlend - adsRate * 1.25);
    }

    /* ---- 閹广垹鑴?---- */
    if (this.reloading && !this.reloadSettled) {
      const rp = (nowMs - this.reloadStartAt) / Math.max(1, this.reloadDur || FEEL.reloadMs);
      if (rp >= 0.72) {
        /* 弹匣拍进去那一拍就把子弹给玩家：剩下的拉栓只是表演 */
        this.refillAmmo();
        this.reloadSettled = true;
      }
    }
    if (this.reloading && nowMs >= this.reloadEndAt) this.finishReload();

    /* ---- 闂佸湱顣介弲婊堝汲鎼淬劌绠掗柕蹇曞濡插鏌ㄥ☉娆庝孩闁稿繗椴哥粙澶屸偓锝庡亝缁绢垳绱掔€ｎ剙浠洪柍褜鍏涢悞锔惧垝閿曞倹鐓ｉ柛娆忣槹缁绢垶鏌?---- */
    let spreadMul = 1;
    if (p.isCrouched) spreadMul *= FEEL.crouchSpreadMul;
    if (p.isSliding) spreadMul *= FEEL.slideSpreadMul;
    if (p.airborne) spreadMul *= (p.adsBlend > 0.5 ? FEEL.airAdsSpreadMul : FEEL.airSpreadMul);
    const base = THREE.MathUtils.lerp(FEEL.spreadHipBase, FEEL.spreadAdsBase, p.adsBlend) * spreadMul;
    this.spreadBase = base;
    this.spread = Math.max(base, this.spread - FEEL.spreadRecover * dt);

    /* ---- 閻庢喒鍋撻柣?---- */
    const interval = 60000 / this.spec.rpm;
    const canFire = (!this.reloading || this.reloadSettled) && this.ammo > 0 && !(this.swapDip > 0.15);

    if (firing && canFire && (nowMs - this.lastShotAt) >= interval) {
      this.fire(nowMs, dt);
    }

    // 松开扳机 → 连发计数归零，下一发重新享受前三发可控
    if (!firing) {
      if (nowMs - this.lastReleaseAt > 120) this.shotInBurst = 0;
    } else {
      this.lastReleaseAt = nowMs;
    }

    // 空仓响一声（节流 180ms）
    if (firing && !this.reloading && this.ammo === 0 && (nowMs - (this._lastDry || 0)) > 180) {
      this._lastDry = nowMs;
      audio.dryFire();
    }
    // 打空自动换弹
    if (this.ammo === 0 && !this.reloading && this.reserve > 0) this.startReload(nowMs);

    /* ---- 闁荤喐鐟ュΛ婊堬綖鎼淬劍鏅慨姗嗗幖鎼村﹦鈧鍠氶幊鎾存叏閳哄倹濯存繝濠冨姉缁€鍑渙D 閻庢鍠栫换鎰板垂鎼粹檧鏋旂痪鏉款槺缁€? 闂佸憡鑹炬绋款焽濡や焦濯寸€广儱娉?+ 闂佸搫顑愭禍婊嗐亹濞戙垺鍊舵い鎰╁灩鐢劑鎮跺☉娆愮凡闁?---- */
    const recoilKick = Math.min(p.recoilPitch * 0.006, 0.035);
    const rl = this.reloadPose(nowMs);
    const targetPos = new THREE.Vector3().lerpVectors(this.baseRigPos, this.adsRigPos, p.adsBlend);
    targetPos.x += rl.x;
    targetPos.y += rl.y;
    targetPos.z += recoilKick * 1.6 + rl.z;
    targetPos.y += recoilKick * 0.6;
    /* 换枪入场：新枪从下方抬起，0.3s 内不能开火 */
    if (this.swapDip > 0) {
      this.swapDip = Math.max(0, this.swapDip - dt * 3.4);
      targetPos.y -= this.swapDip * 0.34;
      targetPos.z += this.swapDip * 0.14;
      targetPos.x += this.swapDip * 0.05;
    }

    /* 直接跟随目标位：pose 本身已经是时间的连续函数，
       再用 lerp 平滑会把起手与收尾各拖软 60-100ms，正是"没有顿挫"的元凶。 */
    this.rig.position.copy(targetPos);
    this.rig.rotation.x = -recoilKick * 1.8 + rl.rx;
    this.rig.rotation.y = rl.ry;
    this.rig.rotation.z = rl.rz;

    /* 左手跟着换弹曲线走：平时握护木，换弹时去摸弹匣井 */
    if (this.leftGrip) {
      this.leftGrip.position.set(rl.hipX, rl.hipY, rl.hipZ);
    }
    /* 閻庢鍠氶幊鎾朵焊閸垺宕夐柣鏃傚劋缁插鏌涢弬璇插缂傚秵姊婚幐褏鏁鍓х崶闂佽偐顥愭禍顒勨€栭崶顒€绫嶉柡鍫㈡暩閻熸捇鏌涜婵挳鎳熼悢灏佹闁割偅绺挎禍濂告煥濞戞ɑ婀扮憸鏉垮暣瀹曟濡烽敂绛嬫Н婵炲姴绨肩粭鍛村棘閻熸澘纾抽柛銉у仦濞?*/
    if (this.magMesh) {
      this.magMesh.position.y = this.magBase.y + rl.magY;
      this.magMesh.position.z = this.magBase.z + rl.magZ;
      this.magMesh.visible = rl.magVisible;
      this.magMesh.rotation.x = 0.10 + rl.magRot;
    }
    /* 弹匣底板跟弹匣同步（同一条 rl 曲线）：不然换弹时"弹匣掉下去、底板还在枪上" */
    if (this.magBottom) {
      this.magBottom.position.y = this.magBottomBase.y + rl.magY;
      this.magBottom.position.z = this.magBottomBase.z + rl.magZ;
      this.magBottom.visible = rl.magVisible;
      this.magBottom.rotation.x = 0.16 + rl.magRot;
    }

    if (this.flash.material.opacity > 0) {
      this.flash.material.opacity = Math.max(0, this.flash.material.opacity - dtMs / FEEL.muzzleFlashMs);
      this.flashLight.intensity = this.flash.material.opacity * 22;
    }

    /* ---- 闂佸搫娲ら崯鍧楀储濠婂嫮鈻旈幖杈剧导缁辨垿鏌ゆウ澶稿惈闁轰焦鎹囧畷銊╂寠婢跺櫙闁?---- */
    for (const t of this.tracers) {
      if (!t.visible) continue;
      t.userData.ttl -= dtMs;
      if (t.userData.ttl <= 0) { t.visible = false; continue; }
      t.material.opacity = Math.max(0, t.userData.ttl / 90) * 0.85;
    }
    for (const s of this.sparks) {
      if (!s.visible) continue;
      s.userData.ttl -= dtMs;
      if (s.userData.ttl <= 0) { s.visible = false; continue; }
      s.position.addScaledVector(s.userData.vel, dt);
      s.userData.vel.y -= 9 * dt;
      s.material.opacity = Math.max(0, s.userData.ttl / 260);
    }
  }

  fire(nowMs, dt) {
    const p = this.player;
    /* 尾部（拉栓段）被开火打断：直接结束换弹，别让枪一边抽一边打 */
    if (this.reloading && this.reloadSettled) {
      this.reloading = false;
      this.reloadSettled = false;
    }
    audio.shot();
    this.lastShotAt = nowMs;
    this.ammo -= 1;
    this.shotInBurst += 1;

    /* ---- 闂佸憡鑹炬绋款焽濡ゅ懎绀夋繛鎴濈－缁愭鏌?N 闂佸憡鐟﹂崹浣冦亹閺屻儱绠崇憸婵堟濠靛洨鈻曢悗锝庝簼閸婇潧鈽夐幘绛瑰姛闁?---- */
    const isFirst = this.shotInBurst <= FEEL.recoilFirstN;
    p.applyRecoil(isFirst);

    /* ---- 闂佸湱顣介弲婊堝汲鎼淬劍鏅慨姗嗗幖閻﹁崵鎲搁悧鍫熷碍濠⒀呭Т椤曪綁鎮╅懠顒傦紱闁硅壈鎻粻鎾斥枔閵忋倕瀚夐柛婵嗗閻掑﹪寮?---- */
    const baseSpread = this.spreadBase != null
      ? this.spreadBase
      : THREE.MathUtils.lerp(FEEL.spreadHipBase, FEEL.spreadAdsBase, p.adsBlend);
    this.spread = Math.min(FEEL.spreadMax, this.spread + FEEL.spreadPerShot);

    const yawJitter = THREE.MathUtils.degToRad((Math.random() * 2 - 1) * this.spread * 0.5);
    const pitchJitter = THREE.MathUtils.degToRad((Math.random() * 2 - 1) * this.spread * 0.5);

    /* ---- 闁诲繐绻愮€氼噣宕垫惔銊︽櫖婵﹩鍋嗛惌銈夋煟閳轰焦鍟炴繝褉鍋撴繛鎴炴惄閸樿偐缂撴ィ鍐╂櫖閻忕偟鏅弫銊╂煙绾版ɑ娅嗛柡鍡楅叄瀹曟垼绠涘ギ ---- */
    const dir = new THREE.Vector3(0, 0, -1);
    dir.applyEuler(new THREE.Euler(pitchJitter, yawJitter, 0, 'YXZ'));
    dir.applyQuaternion(this.camera.quaternion);

    this.raycaster.set(this.camera.getWorldPosition(new THREE.Vector3()), dir);

    // 收集可命中的 mesh：墙、靶子、敌人放在同一次射线里，取最近的一个
    const hittable = [];
    if (this.solids) {
      for (const m of this.solids) hittable.push(m);
    }
    for (const t of this.targets) {
      if (!t.alive) continue;
      hittable.push(t.body, t.head);
    }
    if (this.enemies) {
      for (const m of this.enemies.hittables) hittable.push(m);
    }

    const hits = this.raycaster.intersectObjects(hittable, false);

    /* ---- 闁荤喐鐟ュΛ婊堬綖鎼淬劍鏅慨姗嗗幘娴犳岸鏌涘▎娆戞偧濞村皷鍋撻梺?---- */
    this.flash.material.opacity = 1;
    this.flashLight.intensity = 22;

    /* ---- 閺囧啿鍘?---- */
    const startPos = this.muzzle.getWorldPosition(new THREE.Vector3());
    let endPos;
    if (hits.length > 0) {
      endPos = hits[0].point.clone();
    } else {
      endPos = startPos.clone().addScaledVector(dir, 40);
    }
    this.spawnTracer(startPos, endPos);

    /* ---- 闂佸憡绋掗崹婵嬫嚈閹寸姷纾奸柟鎯у閺?---- */
    if (hits.length > 0) {
      const hit = hits[0];

      /* 闂佺懓鐏氶幐绋匡耿椤忓懏娅?闂佺銆€閺呮瑧绱?闂侀潻濡囨晶妤€顭垮Ο鑽も枖濠电姴绻掔粣妤呮煕濞嗘ü绨兼繝鈧笟鈧幃姗€顢曢妷銉愶繝鏌ㄥ☉妯侯殭缂佹顦扮€靛ジ濡堕崟顒傛簞闂侀潧妫楅崐鎼併€傞幆顬帡寮埀顒勫疾椤愶絿顩插Δ锕佹硶缁狀噣鏌￠崘顓熺【闁汇劎濮烽惀顏堝垂椤旂厧寮楅梺鐟板⒔閸嬫盯銆傛ィ鍐╂櫖?         闁哄鏅滈悷銉ヮ潩閵娾晛鍙?婵犫拃鍕噯闁稿繑锕㈤獮鎰板灳瀹曞洦鎲ら悗?闂佹眹鍔岀€氼剟宕ｈ箛娑欑劸闁靛鍎抽弶浠嬫煟?闂佺偨鍎查弻锟犲焵?婵炴垶鎸哥粔鐟般€掗崜浣瑰暫濞撴埃鍋撴い銈呭€瑰鍕冀椤愶絿鏆犻梻渚囧墻閸犳浜搁崨鏉戠閵堝懐鏆伴柕?*/
      if (hit.object.userData.wall) {
        const hm = hit.object.userData.hitMat || 'stone';
        this.spawnSparks(hit.point, hm === 'soft' ? 3 : 5);
        /* 打什么响什么：金属叮、木箱闷、石头脆、软物噗。声音还带左右声像。 */
        audio.impact(hm, hit.point, this.player ? this.player.pos : null);
        this.lastHit = { type: 'wall', mat: hm, dist: +hit.distance.toFixed(2) };
        return;
      }

      this.lastHit = {
        type: hit.object.userData.enemy ? 'enemy' : 'target',
        dist: +hit.distance.toFixed(2),
        part: hit.object.userData.part
      };
      const part = hit.object.userData.part;
      const dmg = this.spec.damage * (part === 'head' ? this.spec.headshotMul : 1);

      if (hit.object.userData.enemy && this.enemies) {
        /* 閹垫挾娈戦弰顖涙櫕娴?*/
        this.spawnSparks(hit.point, part === 'head' ? 10 : 6);
        const r = this.enemies.applyHit(hit.object, part, dmg, hit.point);
        if (this.onHit) this.onHit(part, r.killed, 'enemy');
      } else {
        const target = this.targets.find(t => t.body === hit.object || t.head === hit.object);
        if (target) {
          target.hp -= dmg;
          target.hitFlash = 240;

          this.spawnSparks(hit.point, part === 'head' ? 10 : 6);

          const killed = target.hp <= 0;
          if (this.onHit) this.onHit(part, killed, 'target');
          if (killed) {
            this.killTarget(target, nowMs);
          }
        }
      }
    } else {
      this.lastHit = { type: 'none', dist: 0 };
    }
  }

  killTarget(target, nowMs) {
    target.alive = false;
    target.respawnAt = nowMs + FEEL.targetRespawnMs;
    target.group.visible = false;
    if (this.onKill) this.onKill(target);
  }

  spawnTracer(from, to) {
    const t = this.tracers.find(x => !x.visible);
    if (!t) return;
    const len = from.distanceTo(to);
    t.position.copy(from).lerp(to, 0.5);
    t.scale.set(1, len, 1);
    t.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    t.visible = true;
    t.userData.ttl = 90;
    t.material.opacity = 0.85;
  }

  spawnSparks(point, count) {
    for (let i = 0; i < count; i += 1) {
      const s = this.sparks.find(x => !x.visible);
      if (!s) return;
      s.position.copy(point);
      s.visible = true;
      s.userData.ttl = 260;
      s.userData.vel.set(
        (Math.random() * 2 - 1) * 2.2,
        Math.random() * 2.6 + 0.6,
        (Math.random() * 2 - 1) * 2.2
      );
      s.material.opacity = 1;
    }
  }

  /** 闂傚倸鐗愬▔娑㈡偤濞嗘挻鐓傜€广儱娲﹂弲绋库槈閹炬娊顎楃憸鏉跨墦瀹曟瑦绻濆顓ㄧ础闂?*/
  updateTargets(dtMs, nowMs) {
    for (const t of this.targets) {
      if (!t.alive) {
        if (nowMs >= t.respawnAt) {
          t.alive = true;
          t.hp = FEEL.targetHp;
          t.group.visible = true;
          t.body.material.color.setHex(t.baseBodyColor);
          t.head.material.emissiveIntensity = 0.8;
        }
        continue;
      }
      if (t.hitFlash > 0) {
        t.hitFlash -= dtMs;
        const k = Math.max(0, t.hitFlash / 240);
        t.body.material.emissive = new THREE.Color(0xffffff);
        t.body.material.emissiveIntensity = k * 1.6;
        if (t.hitFlash <= 0) {
          t.body.material.emissive = new THREE.Color(0x000000);
          t.body.material.emissiveIntensity = 0;
        }
      }
    }
  }
}