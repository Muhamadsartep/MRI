import bcrypt from "bcryptjs";
import { prisma } from "../src/db.js";
import type { Role } from "../src/domain.js";

interface TemplateSeed {
  title: string;
  modality: "MRI" | "CT" | "XRAY";
  content: string;
  /** Earlier seed title of the same template: that row is renamed instead of duplicated. */
  legacyTitle?: string;
}

const templates: TemplateSeed[] = [
  {
    title: "Normal Brain MRI",
    modality: "MRI",
    content: `TECHNIQUE:
Multiplanar, multisequence MRI of the brain was performed including axial T1, T2, FLAIR, DWI/ADC and SWI sequences, with sagittal T1 and coronal T2 images.

FINDINGS:
Brain parenchyma: Normal grey-white matter differentiation and signal intensity. No focal parenchymal lesion. No abnormal signal on FLAIR or T2-weighted images.
Diffusion: No restricted diffusion to suggest acute infarction.
Haemorrhage: No susceptibility artefact to suggest intracranial haemorrhage or microbleeds.
Ventricles and sulci: Normal size, shape and position. No hydrocephalus. Sulcal and cisternal spaces are normal for age.
Midline structures: No midline shift. Corpus callosum is normal.
Posterior fossa: Cerebellum, pons and medulla are unremarkable. Cerebellopontine angles are clear.
Sella and pituitary: Unremarkable.
Orbits, paranasal sinuses and mastoids: Visualised portions are unremarkable.
Vascular: Normal intracranial flow voids.

IMPRESSION:
Normal MRI of the brain. No evidence of acute infarct, mass lesion, haemorrhage or hydrocephalus.`,
  },
  {
    title: "Lumbar Spine MRI (Disc Herniation)",
    modality: "MRI",
    content: `TECHNIQUE:
Sagittal T1, T2 and STIR, and axial T2-weighted images of the lumbar spine were obtained.

FINDINGS:
Alignment: Preserved lumbar lordosis. No spondylolisthesis.
Vertebral bodies: Normal height and marrow signal. No fracture or destructive lesion.
Conus medullaris: Terminates at the L1 level with normal signal.

L3-L4: Mild disc desiccation with a small broad-based posterior disc bulge. No significant canal or foraminal stenosis.
L4-L5: Disc desiccation and loss of height. There is a [central / paracentral right / paracentral left] disc protrusion indenting the thecal sac and contacting the descending [right / left] L5 nerve root in the lateral recess. Mild to moderate narrowing of the spinal canal. Mild bilateral foraminal narrowing.
L5-S1: Disc desiccation with a posterior disc bulge. Mild bilateral neural foraminal narrowing without definite nerve root compression.

Facet joints: Mild degenerative facet arthropathy at the lower lumbar levels.
Paraspinal soft tissues: Unremarkable.

IMPRESSION:
1. L4-L5 disc herniation (protrusion) with thecal sac indentation and probable [right / left] L5 nerve root compromise. Clinical correlation recommended.
2. Mild disc bulges at L3-L4 and L5-S1 without significant stenosis.
3. Multilevel mild degenerative disc and facet changes.`,
  },
  {
    title: "Brain CT Normal",
    legacyTitle: "Normal Brain CT",
    modality: "CT",
    content: `TECHNIQUE:
Non-contrast axial CT of the brain was performed from the skull base to the vertex with multiplanar reformats.

FINDINGS:
Brain parenchyma: Normal grey-white matter differentiation. No focal hypodensity to suggest acute infarction. No intra-axial or extra-axial mass lesion.
Haemorrhage: No intracranial haemorrhage. No subdural, epidural or subarachnoid collection.
Ventricles and cisterns: Normal size and configuration. Basal cisterns are patent. No hydrocephalus.
Midline: No midline shift or mass effect.
Posterior fossa: Cerebellum and brainstem are unremarkable. Fourth ventricle is midline.
Calvarium and skull base: Intact. No fracture or destructive bone lesion.
Paranasal sinuses and mastoid air cells: Clear.
Orbits: Visualised portions are unremarkable.

IMPRESSION:
Normal non-contrast CT of the brain. No acute intracranial abnormality.`,
  },
  {
    title: "Chest CT (Normal)",
    modality: "CT",
    content: `TECHNIQUE:
Axial CT of the chest was performed [with / without] intravenous contrast, with multiplanar and lung-window reformats.

FINDINGS:
Lungs: Both lungs are clear. No consolidation, mass, nodule or interstitial abnormality. No emphysematous change.
Airways: Trachea and main bronchi are patent and of normal calibre.
Pleura: No pleural effusion, pneumothorax or pleural thickening.
Mediastinum: No mediastinal or hilar lymphadenopathy. Normal mediastinal contour.
Heart and pericardium: Heart size is normal. No pericardial effusion.
Great vessels: Thoracic aorta and pulmonary trunk are of normal calibre.
Chest wall and bones: No destructive bone lesion or acute fracture. Soft tissues are unremarkable.
Upper abdomen: Visualised portions of the liver, spleen and adrenal glands are unremarkable.

IMPRESSION:
Normal CT of the chest. No evidence of mass, consolidation, pleural effusion or lymphadenopathy.`,
  },
  {
    title: "Lumbar Spine Disc Degeneration",
    modality: "MRI",
    content: `TECHNIQUE:
Sagittal T1, T2 and STIR, and axial T2-weighted images of the lumbar spine were obtained.

FINDINGS:
Alignment: Preserved lumbar lordosis. No spondylolisthesis.
Vertebral bodies: Normal height. Normal marrow signal. No fracture or destructive lesion. [Modic type ___ endplate change at ___.]
Conus medullaris: Terminates at the L1 level with normal signal.

Intervertebral discs: Multilevel disc desiccation with loss of disc height, most marked at [L4-L5 / L5-S1].
L3-L4: Mild posterior disc bulge. No significant canal or foraminal stenosis.
L4-L5: Posterior disc bulge indenting the ventral thecal sac. Mild narrowing of the spinal canal. [Mild / moderate] bilateral foraminal narrowing.
L5-S1: Posterior disc bulge with annular fissure. Mild bilateral foraminal narrowing without definite nerve root compression.

Facet joints and ligamentum flavum: Mild to moderate degenerative facet arthropathy and ligamentum flavum thickening at the lower lumbar levels.
Paraspinal soft tissues: Unremarkable.

IMPRESSION:
1. Multilevel lumbar degenerative disc disease, most prominent at [L4-L5 / L5-S1], with disc desiccation, loss of height and posterior disc bulges.
2. Mild canal and foraminal narrowing at the lower lumbar levels. No definite nerve root compression.
3. Mild to moderate facet arthropathy. Clinical correlation recommended.`,
  },
  {
    title: "Chest X-Ray Normal",
    modality: "XRAY",
    content: `TECHNIQUE:
Frontal (PA) chest radiograph [with / without lateral view].

FINDINGS:
Lungs: Both lungs are clear. No focal consolidation, mass or nodule. No interstitial abnormality.
Pleura: No pleural effusion or pneumothorax. Costophrenic angles are sharp.
Heart and mediastinum: Normal cardiac size (cardiothoracic ratio within normal limits). Normal mediastinal contour. Hila are unremarkable.
Trachea: Midline.
Diaphragm: Normal position and contour.
Bones and soft tissues: No acute fracture or destructive bone lesion. Soft tissues are unremarkable.

IMPRESSION:
Normal chest radiograph. No acute cardiopulmonary abnormality.`,
  },
  {
    title: "Normal Lumbar Spine MRI",
    modality: "MRI",
    content: `TECHNIQUE:
Sagittal T1, T2 and STIR, and axial T2-weighted images of the lumbar spine were obtained.

FINDINGS:
Alignment: Normal lumbar lordosis. No spondylolisthesis.
Vertebral bodies: Normal height and marrow signal. No fracture, marrow infiltration or destructive lesion.
Intervertebral discs: Normal height and hydration at all lumbar levels. No disc bulge, protrusion or extrusion.
Spinal canal and foramina: Canal and neural foramina are patent. No nerve root compression.
Conus medullaris: Terminates at the L1 level with normal signal.
Facet joints and ligamentum flavum: Unremarkable.
Paraspinal soft tissues: Unremarkable.

IMPRESSION:
Normal MRI of the lumbar spine. No disc herniation, canal stenosis or nerve root compression.`,
  },
  {
    title: "Cervical Spine MRI (Degenerative Changes)",
    modality: "MRI",
    content: `TECHNIQUE:
Sagittal T1, T2 and STIR, and axial T2/GRE-weighted images of the cervical spine were obtained.

FINDINGS:
Alignment: Straightening of the normal cervical lordosis. No listhesis.
Vertebral bodies: Normal marrow signal. Mild anterior marginal osteophytes at the mid-cervical levels.
C4-C5: Disc desiccation with a small posterior disc bulge. No significant canal or foraminal stenosis.
C5-C6: Disc desiccation and loss of height. [Central / right paracentral / left paracentral] disc protrusion indenting the ventral thecal sac with mild narrowing of the spinal canal. Mild [right / left] foraminal narrowing from uncovertebral hypertrophy.
C6-C7: Mild posterior disc bulge without neural compromise.
Spinal cord: Normal calibre and signal intensity. No myelopathic change.
Craniovertebral junction: Unremarkable.
Paravertebral soft tissues: Unremarkable.

IMPRESSION:
1. Multilevel cervical spondylosis, most prominent at C5-C6 with a disc protrusion and mild canal narrowing.
2. No cord compression or abnormal cord signal.
3. Loss of cervical lordosis, which may be positional or related to muscle spasm.`,
  },
  {
    title: "Knee MRI Normal",
    legacyTitle: "Knee MRI (Normal)",
    modality: "MRI",
    content: `TECHNIQUE:
Multiplanar, multisequence MRI of the [right / left] knee was performed including proton-density fat-saturated sequences in three planes and a sagittal T1 sequence.

FINDINGS:
Menisci: The medial and lateral menisci are normal in morphology and signal. No meniscal tear.
Cruciate ligaments: Anterior and posterior cruciate ligaments are intact.
Collateral ligaments: Medial and lateral collateral ligament complexes are intact.
Extensor mechanism: Quadriceps and patellar tendons are intact. Patellar alignment is normal.
Articular cartilage: Preserved thickness in all compartments. No focal chondral defect.
Bone marrow: Normal signal. No bone contusion, fracture or osteonecrosis.
Joint: No significant effusion. No popliteal (Baker) cyst.
Soft tissues: Unremarkable.

IMPRESSION:
Normal MRI of the knee. No internal derangement.`,
  },
  {
    title: "Abdomen & Pelvis CT (Normal)",
    modality: "CT",
    content: `TECHNIQUE:
Axial CT of the abdomen and pelvis was performed [with / without] oral and intravenous contrast, with multiplanar reformats.

FINDINGS:
Liver: Normal size and attenuation. No focal lesion. Intrahepatic and extrahepatic bile ducts are not dilated.
Gallbladder: Unremarkable. No calculi.
Pancreas and spleen: Normal in size and appearance.
Adrenal glands: Normal.
Kidneys and ureters: Both kidneys are normal in size and enhancement. No calculi, mass or hydronephrosis.
Bowel: No bowel wall thickening or obstruction. Appendix is normal.
Peritoneum and mesentery: No free fluid, free air or lymphadenopathy.
Vessels: Abdominal aorta and IVC are of normal calibre.
Pelvis: Urinary bladder is unremarkable. [Uterus and ovaries / Prostate and seminal vesicles] are unremarkable.
Bones and soft tissues: No destructive bone lesion. Abdominal wall is intact.

IMPRESSION:
Normal CT of the abdomen and pelvis. No acute abdominal or pelvic pathology.`,
  },
];

interface UserSeed {
  username: string;
  password: string;
  fullName: string;
  role: Role;
}

// Initial accounts. Change these passwords after the first sign-in on a real installation.
const users: UserSeed[] = [
  { username: "staff", password: "staff123", fullName: "Reception Staff", role: "STAFF" },
  {
    username: "doctor",
    password: "doctor123",
    fullName: "Dr. Karwan Ahmed - Consultant Radiologist",
    role: "DOCTOR",
  },
  { username: "admin", password: "admin123", fullName: "Center Administrator", role: "ADMIN" },
];

async function seedUsers(): Promise<void> {
  for (const u of users) {
    await prisma.user.upsert({
      where: { username: u.username },
      // Existing accounts are left untouched: an admin may have renamed them, changed the role or reset the password.
      update: {},
      create: {
        username: u.username,
        passwordHash: await bcrypt.hash(u.password, 10),
        fullName: u.fullName,
        role: u.role,
      },
    });
  }
  console.log(`User accounts ensured: ${users.map((u) => u.username).join(", ")}.`);
}

interface ExamSeed {
  name: string;
  modality: "MRI" | "CT" | "XRAY";
  /** IQD */
  defaultPrice: number;
}

// Starter price list (editable later). XRAY exams can be added the same way.
const exams: ExamSeed[] = [
  { name: "MRI Brain", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Brain with Contrast", modality: "MRI", defaultPrice: 35000 },
  { name: "MRI Cervical Spine", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Thoracic Spine", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Lumbar Spine", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Knee", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Shoulder", modality: "MRI", defaultPrice: 25000 },
  { name: "MRI Abdomen", modality: "MRI", defaultPrice: 30000 },
  { name: "MRI Pelvis", modality: "MRI", defaultPrice: 30000 },
  { name: "CT Brain", modality: "CT", defaultPrice: 15000 },
  { name: "CT Chest", modality: "CT", defaultPrice: 15000 },
  { name: "CT Abdomen & Pelvis", modality: "CT", defaultPrice: 20000 },
  { name: "CT Paranasal Sinuses", modality: "CT", defaultPrice: 15000 },
  { name: "CT Cervical Spine", modality: "CT", defaultPrice: 15000 },
  { name: "CT KUB (Urinary Tract)", modality: "CT", defaultPrice: 15000 },
  { name: "X-Ray Chest", modality: "XRAY", defaultPrice: 5000 },
  { name: "X-Ray Spine", modality: "XRAY", defaultPrice: 5000 },
  { name: "X-Ray Pelvis", modality: "XRAY", defaultPrice: 5000 },
  { name: "X-Ray Extremity", modality: "XRAY", defaultPrice: 5000 },
  { name: "X-Ray Abdomen", modality: "XRAY", defaultPrice: 5000 },
];

async function seedExamCatalog(): Promise<void> {
  for (const e of exams) {
    await prisma.examCatalog.upsert({
      where: { name_modality: { name: e.name, modality: e.modality } },
      // Prices and the active flag may have been edited since the first seed: keep them.
      update: {},
      create: { name: e.name, modality: e.modality, defaultPrice: e.defaultPrice, active: true },
    });
  }
  console.log(`Exam catalog ensured: ${exams.length} exams.`);
}

async function main(): Promise<void> {
  await seedUsers();
  await seedExamCatalog();
  let created = 0;
  for (const { legacyTitle, ...template } of templates) {
    const titles = legacyTitle ? [template.title, legacyTitle] : [template.title];
    const existing = await prisma.reportTemplate.findFirst({
      where: { title: { in: titles }, modality: template.modality },
    });
    if (existing) {
      await prisma.reportTemplate.update({
        where: { id: existing.id },
        data: { title: template.title, content: template.content },
      });
    } else {
      await prisma.reportTemplate.create({ data: template });
      created += 1;
    }
  }
  console.log(`Seed complete: ${created} created, ${templates.length - created} updated.`);
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
