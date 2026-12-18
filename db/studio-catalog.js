'use strict';
/**
 * How the Earthwork Takeoff Studio files become projects.
 *
 * Alamo base and the east alternate are ONE project with two scenarios (base and alternate).
 * They are the same Phase 7 streetscape, two plan sheets, two grids.
 *
 * Innovation is ONE project with three scenarios. The files name one job at 1222 Kelly Pkwy.
 * innovation.json is the Phases 2 and 3 model. innovation_p2.json and innovation_p3.json
 * are the Phase 2 and Phase 3 grids. There is no phase 1 file in this set.
 *
 * data.json is Building 820 Parking Lot at Brooks City Base (its `name` field). The filename
 * is historical; it is not a second copy of another job.
 *
 * stony.json is Stony Point HS Additions & Renovations Package 2 (Round Rock ISD), its own project.
 *
 * Buc-ee's grid attaches to the existing sample project (ce08cc827c). It does not create
 * a second project and it does not touch the $18,405,662.10 bid.
 */

const BUCEES_PROJECT_ID = 'ce08cc827c';

const INNOVATION_REF_FLAG = 'reference.cut_cy and reference.fill_cy are the same numbers on the Phases 2 and 3 file and on the phase 2 and phase 3 files; they are stored as written and may describe the overall model rather than this grid alone';

const STUDIO_JOBS = [
  {
    key: 'brooks',
    file: 'data.json',
    projectId: 'proj-brooks-820',
    projectName: 'Building 820 Parking Lot - Brooks City Base',
    location: null,
    versionId: 'ew-brooks',
    scenarioKey: 'brooks',
    scenarioRole: 'site',
    sort: 0,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'data_aerial.png',
    grading: null,
    projectFlags: ['city is not stated beyond the name Brooks City Base', 'region left null; TX-HEB is the rate library, not this job'],
  },
  {
    key: 'bucees',
    file: 'bucees.json',
    projectId: BUCEES_PROJECT_ID,
    attachExisting: true,
    versionId: 'ew-bucees',
    scenarioKey: 'bucees',
    scenarioRole: 'site',
    sort: 1,
    aerial: 'bucees_aerial.png',
    grading: null,
    projectFlags: [],
  },
  {
    key: 'va',
    file: 'va.json',
    projectId: 'proj-va-cboc',
    projectName: 'VA CBOC San Marcos TX (Crystal River)',
    location: null,
    versionId: 'ew-va',
    scenarioKey: 'va',
    scenarioRole: 'site',
    sort: 2,
    aerial: null,
    grading: null,
    projectFlags: ['place is only what the job name says: San Marcos TX (Crystal River)', 'no aerial file shipped with this job'],
  },
  {
    key: 'alamo-base',
    file: 'alamo_base.json',
    projectId: 'proj-alamo-church-p7',
    projectName: 'Alamo Church Phase 7',
    location: null,
    versionId: 'ew-alamo-base',
    scenarioKey: 'base',
    scenarioRole: 'base',
    sort: 4,
    aerial: null,
    grading: 'alamo_base_grading.png',
    projectFlags: ['city is not in the job file; the sheet is E. Houston St west', 'base and east alternate are two scenarios on this one project'],
  },
  {
    key: 'alamo-alt',
    file: 'alamo_alt.json',
    projectId: 'proj-alamo-church-p7',
    versionId: 'ew-alamo-alt',
    scenarioKey: 'alternate',
    scenarioRole: 'alternate',
    sort: 5,
    aerial: null,
    grading: 'alamo_alt_grading.png',
    projectFlags: [],
    extraFlags: ['east add alternate (sheet C3.10) on Alamo Church Phase 7'],
  },
  {
    key: 'innovation-phases',
    file: 'innovation.json',
    projectId: 'proj-innovation-b2',
    projectName: 'Innovation Building #2 - Innovation Industrial Park',
    location: '1222 Kelly Pkwy, San Antonio TX',
    versionId: 'ew-innovation-phases',
    scenarioKey: 'phases-2-3',
    scenarioRole: 'site',
    sort: 6,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'innovation_aerial.png',
    grading: 'innovation_grading.png',
    projectFlags: ['one project for the three Innovation grids', 'no phase 1 file is in this set'],
    extraFlags: [INNOVATION_REF_FLAG],
  },
  {
    key: 'innovation-p2',
    file: 'innovation_p2.json',
    projectId: 'proj-innovation-b2',
    versionId: 'ew-innovation-p2',
    scenarioKey: 'phase-2',
    scenarioRole: 'phase',
    sort: 7,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'innovation_p2_aerial.png',
    grading: 'innovation_p2_grading.png',
    extraFlags: [INNOVATION_REF_FLAG, 'grid is Phase 2 (Buildings 1-3)'],
  },
  {
    key: 'innovation-p3',
    file: 'innovation_p3.json',
    projectId: 'proj-innovation-b2',
    versionId: 'ew-innovation-p3',
    scenarioKey: 'phase-3',
    scenarioRole: 'phase',
    sort: 8,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'innovation_p3_aerial.png',
    grading: 'innovation_p3_grading.png',
    extraFlags: [INNOVATION_REF_FLAG, 'grid is Phase 3 (Buildings 4-7)'],
  },
  {
    key: 'stony',
    file: 'stony.json',
    projectId: 'proj-stony-point-hs',
    projectName: 'Stony Point HS Additions & Renovations, Package 2',
    location: 'Round Rock ISD, Round Rock TX',
    versionId: 'ew-stony',
    scenarioKey: 'stony',
    scenarioRole: 'site',
    sort: 9,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'stony_aerial.png',
    grading: 'stony_grading.png',
    projectFlags: ['geotechnical report cited on S001 is not in the bid documents', 'the file carries its own equipment, crew and production rates from the HeavyBid cost report 26-1-085 (key bid); they are not loaded into the company rate library'],
  },
  {
    // Rudeloff Road Phase 2 (City of Seguin), its own project. The grid is laid out along the road
    // (x = station, y = offset); the aerial and the plan sheets are baked onto that straightened grid.
    // modelRev 2: drone and engineer existing grounds, 26 in pavement section; replaces a studio-edited grid, keeps the bid.
    // modelRev 3: finished grade from the engineer's TBC surface (Rudeloff Finished Surface.ttm) and the revised linework.
    key: 'rudeloff',
    file: 'rudeloff.json',
    projectId: 'proj-rudeloff-road-p2',
    projectName: 'Rudeloff Road Phase 2',
    location: 'City of Seguin, Guadalupe County TX',
    versionId: 'ew-rudeloff',
    scenarioKey: 'rudeloff',
    scenarioRole: 'site',
    sort: 10,
    modelRev: 3,
    aerial: 'rudeloff_aerial.png',
    grading: 'rudeloff_plan.png',
    projectFlags: ['grid is in road stationing (x = station, y = offset), not state plane', 'finished grade is the engineer TBC surface (Rudeloff Finished Surface.ttm, 2026-12-03); the first linework file was an older design', 'earthwork measured to the bottom of the 12 in lime-treated subgrade under pavement, as the plan Summary of Earthwork does', 'utility depths are cover assumptions; culvert layouts and water profiles not read'],
  },
  {
    // The Thomas at Westpointe (Weis Builders bid, 11.16.2026), its own project with the bid form's four sections.
    // thomas.json is the Project Site: phase 0 = Lot 1 Block 49 (onsite), phases 1 and 2 = the offsite access drive and
    // roundabout and the Wiseman Blvd frontage. The three breakouts are small grids around their work.
    // modelRev 2 (all four, 2026-12-08): storm and sewer pipe split by depth class, 4 in stripping, grading limit holes
    // filled, map placed in surface coordinates (Bexar 1.00017); replaces the model, keeps the bid (prices, tax 8.25%).
    // modelRev 3 (all four, 2026-12-08): Core & Main bid 5283990 lines (RPZ, risers, lots) get crews; notes cite the bid.
    // modelRev 4 (Project Site): overlay of the C4.00 Overall Site Plan from the civil permit set, fitted to the CAD.
    // modelRev 5 (Project Site) / 4 (Sewer Extension): pipes and structures in 3D at the plan inverts (job key util3d).
    // modelRev 6 (Project Site) / 5 (Sewer Extension): water at plan minimum cover (public 5 ft, private 4 ft); manhole extra depth over 6 ft as a VF line.
    // modelRev 7 (Project Site): construction entrance and yard from the C3.00 SWPPP for the job sequence playback (job key sequence).
    key: 'thomas',
    file: 'thomas.json',
    projectId: 'proj-thomas-westpointe',
    projectName: 'The Thomas at Westpointe',
    location: 'Wiseman Blvd, San Antonio TX (Bexar County)',
    versionId: 'ew-thomas-site',
    scenarioKey: 'project-site',
    scenarioRole: 'site',
    sort: 11,
    // modelRev 8 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 8,
    aerial: null,
    grading: 'thomas_grading.png',
    projectFlags: ['the files carry their own equipment, crew and production rates (HeavyBid cost report 26-1-085 plus estimator rates); they are not loaded into the company rate library', 'utility material prices are Core & Main bid 5283990 (rev 12/2/26, quote rule rev 3); storm structures, select fill, aggregate and erosion control are estimator budget prices (quote THOMAS-BUDGET-2026-12)', 'scope is earthwork and utilities only: paving, curb, flatwork, walls, signals, striping and landscape are by others', 'sales tax 8.25% on materials is set in the bid fees of all four jobs (quote rule rev 2)', 'storm and sewer pipe are split by depth class (0-6, 6-8, 8-10 ft ...): ground to invert from the structure rims and inverts on the plans and the sewer extension profiles'],
    extraFlags: ['onsite = phase 0 (Lot 1 Block 49); offsite = phases 1 and 2 (access easement, Wiseman frontage)', 'building pad fill is select fill (geotech), carried as a priced line; the general fill excludes it'],
  },
  {
    key: 'thomas-sewer',
    file: 'thomas_sewer.json',
    projectId: 'proj-thomas-westpointe',
    versionId: 'ew-thomas-sewer',
    scenarioKey: 'sewer-extension',
    scenarioRole: 'alternate',
    sort: 12,
    // modelRev 6 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 6,
    aerial: null,
    grading: null,
    extraFlags: ['bid form breakout: Sitework - Sewer Extension (offsite public sewer)', 'grid is a 30 ft corridor along the sewer route; pipe split by depth class from the profile ground and invert lines (C8.02-C8.04); the 173 LF in the bored casing is a separate row'],
  },
  {
    key: 'thomas-tillman',
    file: 'thomas_tillman.json',
    projectId: 'proj-thomas-westpointe',
    versionId: 'ew-thomas-tillman',
    scenarioKey: 'wiseman-tillman',
    scenarioRole: 'alternate',
    sort: 13,
    modelRev: 3,
    aerial: null,
    grading: null,
    extraFlags: ['bid form breakout: Sitework - Wiseman and Tillman (curb ramps)', 'map is a 50 ft circle near the work; quantities are extras, not grid cells'],
  },
  {
    key: 'thomas-cottonwood',
    file: 'thomas_cottonwood.json',
    projectId: 'proj-thomas-westpointe',
    versionId: 'ew-thomas-cottonwood',
    scenarioKey: 'cottonwood-wiseman',
    scenarioRole: 'alternate',
    sort: 14,
    modelRev: 3,
    aerial: null,
    grading: null,
    extraFlags: ['bid form breakout: Sitework - Cottonwood and Wiseman (median conversion)', 'map location is a placeholder; quantities are extras from the TxDOT item list, not grid cells'],
  },
  {
    // Carrizo System Expansion raw water pipeline and well sites (Alliance Regional Water Authority, Kimley-Horn,
    // stamped 5/22/2026, Addendum 5). Two jobs, one per pipeline segment. Existing ground is the Civil 3D survey surface
    // (topo DWG); roads and well sites are box-cut for 9 in flex base on 6 in lime.
    // modelRev 2 (both): rebuilt in real coordinates (state plane surface ft, 5 ft cells) instead of straightened strips;
    // lidar ground around the survey corridor for the picture (job key context3d), aerial from Esri Wayback 2026-01-29.
    key: 'carrizo-1c',
    file: 'carrizo_1c.json',
    projectId: 'proj-carrizo-arwa',
    projectName: 'Carrizo System Expansion Raw Water Pipeline and Well Sites (ARWA)',
    location: 'Caldwell County TX (near Luling)',
    versionId: 'ew-carrizo-1c',
    scenarioKey: 'segment-1c',
    scenarioRole: 'site',
    sort: 15,
    // modelRev 3 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 3,
    aerial: 'carrizo_1c_aerial.png',
    grading: null,
    projectFlags: ['grids are Texas South Central state plane, surface ft (x 1.00013), 5 ft cells; outside the survey corridor the ground is USGS 3DEP lidar for the picture only', 'access roads follow existing grade (plan FG within about 0.1 ft of EG), so road earthwork is the 9 in base box', 'well pads: existing-ground plane raised by mean proposed spot minus mean existing spot, 4:1 tie-in', 'survey gaps (1C STA 87+40 to 108+20, ends of 1C-02 and 1D-05, well site 5) use the plan profile existing ground', 'valve counts halve the callouts (each appears on the plan and the profile); silt fence and lime tons are estimates', 'not in scope: well drilling, pumps, well head and yard piping, slabs, electrical'],
    extraFlags: ['Segment 1C: mainline 20 / 16 / 12 in, laterals 1C-02, 1C-03, 1C-04, well sites 1-4, roads C, C1, C2, C3, crossings A and B'],
  },
  {
    key: 'carrizo-1d',
    file: 'carrizo_1d.json',
    projectId: 'proj-carrizo-arwa',
    versionId: 'ew-carrizo-1d',
    scenarioKey: 'segment-1d',
    scenarioRole: 'alternate',
    sort: 16,
    // modelRev 3 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 3,
    aerial: 'carrizo_1d_aerial.png',
    grading: null,
    extraFlags: ['Segment 1D: mainline 24 / 20 / 16 in, laterals 1D-05, 1D-10, 1D-11, well sites 5, 10, 11, roads D, D10, D11, crossings C and D'],
  },
  {
    // Methodist Hospital Parking Garage 4 and Support Services (HCA; Perkins&Will, Catalyst Design Group civil, permit
    // set 11/06/2026, civil composite DWG 2026-11-24; ECS geotech 20:2587). CAD is Texas South Central GRID (no surface
    // factor). Storm A1-A12, the sewer main reroute, gas and electric are in the early release package (ERP), not here.
    key: 'methodist-garage',
    file: 'methodist_garage.json',
    projectId: 'proj-methodist-garage4',
    projectName: 'Methodist Hospital - Parking Garage 4 and Support Services',
    location: 'San Antonio TX (Bexar County)',
    versionId: 'ew-methodist-garage4',
    scenarioKey: 'permit-set',
    scenarioRole: 'site',
    sort: 17,
    // modelRev 2 (2026-12-16): every utility line its own named alignment, water/sewer joined at each bend and tee (3D only; takeoff unchanged).
    modelRev: 2,
    aerial: 'methodist_garage_aerial.png',
    grading: null,
    projectFlags: ['grid is Texas South Central state plane GRID ft (EPSG:2278, no surface factor), 2 ft cells; outside the survey the ground is USGS 3DEP lidar for the picture only', 'starred C6.0 storm (A1-A12), the rerouted sewer main, gas and electric are installed with the early release package: listed, not priced', 'asphalt sections are the upper end of the C8.0 ranges (geotech has no pavement section): 5 on 8 in heavy, 3 on 6 in light', 'over-excavation of possible fill under Level 1 assumed 5 ft below existing (geotech 2.5-10 ft): ALLOWANCE', 'sub-level dewatering is an allowance; shoring flagged, not priced', 'not in scope: paving materials, walls, garage structure and drilled piers'],
    extraFlags: [],
  },
  {
    // Lytle Project 1: LYT 100 data center buildings 01 and 02, Lytle TX (Westwood 30% schematic 11/06/2026). The CAD is
    // the user's AGTEK model in a local frame, placed on state plane by fitting its existing contours to USGS lidar.
    // Utilities from the 30% sheet linework; prices backed into the WPM utility budget (rev per meeting 12/9/2026).
    key: 'lytle-project1',
    file: 'lytle_project1.json',
    projectId: 'proj-lytle-lyt100',
    projectName: 'Lytle Project 1 - LYT100 Data Center Buildings 01 and 02',
    location: 'Lytle TX (Atascosa County)',
    versionId: 'ew-lytle-project1',
    scenarioKey: 'schematic-30',
    scenarioRole: 'site',
    sort: 18,
    modelRev: 4,
    aerial: 'lytle_project1_aerial.png',
    grading: 'lytle_project1_grading.png',
    projectFlags: ['AGTEK model placed on Texas South Central grid (EPSG:2278) by a lidar fit: rotation 10.508 deg, median 0.32 ft; 5 ft cells', '30% set: no pipe sizes or structure labels; footage split in the proposal size mix, structure types read from symbol size (confirm the 10x10 symbols as 6x6 junction boxes)', 'items not shown at 30% (valves, SETs, downspouts, castings, meters, septic) carry the proposal quantity', 'earthwork is reference only: the proposal is utilities', 'utility depths are WPM design (no profiles); the clash check reflects that design', 'every utility line is its own named alignment on the drawn linework (names are ours: the 30% set has none); water and sewer joined at each bend and tee', 'about 5,900 ft of storm is drawn as FUTURE STORM DRAIN: shown pale and left out of the design, but still in the takeoff storm footage (confirm scope)', 'two storm outfalls (ST-B, ST-G) arrive 1.6 to 2.7 ft below their headwall ground at minimum slope and cover: engineer question'],
    extraFlags: [],
  },
  {
    // HMT: 4454 FM 482 grading project, New Braunfels TX. One sheet (C2.0 floodplain mitigation grading exhibit, no CAD).
    // Existing contours solved from 45 labels plus lidar steps between neighbours; the storage yard is its own area so it
    // can be raised or lowered in the page for the LOMR / CLOMR cut-fill balance.
    key: 'hmt',
    file: 'hmt.json',
    projectId: 'proj-hmt-fm482',
    projectName: 'HMT - 4454 FM 482 Floodplain Mitigation Grading',
    location: 'New Braunfels TX (Comal County)',
    versionId: 'ew-hmt',
    scenarioKey: 'exhibit-c2',
    scenarioRole: 'site',
    sort: 19,
    modelRev: 1,
    aerial: 'hmt_aerial.png',
    grading: 'hmt_grading.png',
    projectFlags: ['plans only: one exhibit sheet placed by its own state plane tie (EPSG:2278), 2 ft cells', 'the exhibit shows no base flood elevation: all cut and fill inside the limits is read as floodplain storage', 'unlabelled contours: existing from labelled neighbours and lidar steps, proposed from the existing contour they end on', 'no pavement section shown: the yard is carried at 0 in'],
    extraFlags: [],
  },
  {
    // Project Unicorn: Site C Turnercrest Phase 2, 11101 SH 142, Maxwell TX (Kimley-Horn 060027703, 445-sheet plan set
    // dated 09/23/2026, no CAD and no geotech supplied). Linework by the CAD layer names the PDF keeps; the plan's
    // existing contours are the Phase 1 mass-grading design surface, not a survey.
    key: 'unicorn',
    file: 'unicorn.json',
    projectId: 'proj-unicorn-turnercrest-p2',
    projectName: 'Project Unicorn - Site C Turnercrest Phase 2',
    location: 'Maxwell TX (Caldwell County)',
    versionId: 'ew-unicorn',
    scenarioKey: 'plans-2026-09-23',
    scenarioRole: 'site',
    sort: 20,
    modelRev: 8,
    aerial: 'unicorn_aerial.png',
    projectFlags: ['plans only: placed on Texas South Central grid (EPSG:2278) from one control pair on C1100 and the north arrow, 5 ft cells', 'existing ground is the Phase 1 mass-grading DESIGN surface (C001), not field verified', 'no geotechnical report supplied (Terracon 96255207 cited): building pad 12 in and gravel 6 in are placeholders', 'finish surface from the 1 ft contours: against 870 plan spot grades median -0.10 ft, 90th percentile 3.0 ft', '3D pipes follow finish grade at a typical depth, not the keyed inverts: the engineering checks and clash list test the model', '5,860 LF of medium voltage duct bank has no profile in this set (C1007-C1009 missing): carried at the largest section, confirm', 'missing sheets: C317, C444, C446, C447, C885, C1007-C1009', 'every utility line is its own named alignment, placed by hand from the plan sheets and audited (several earlier automatic placements were in the wrong yard); water and sewer joined at each bend and tee', 'SCADA duct banks are drawn as two faces 2 ft apart: the takeoff SCADA footage measures the CAD layer and may count both (check)'],
    extraFlags: [],
  },
  {
    // SAT 93: Microsoft data center, CR 381, Medina County TX (WSP civil, Turner GC), WPM job 26-51. Civil IFC set 07 Sep 2026
    // with a text layer, plus the project utilities CAD (Civil 3D pipe network). First in the job list.
    key: 'sat93',
    file: 'sat93.json',
    projectId: 'proj-sat93',
    projectName: 'SAT 93 - Microsoft data center (WPM 26-51)',
    location: 'CR 381, Medina County TX (San Antonio area)',
    versionId: 'ew-sat93',
    scenarioKey: 'ifc-2026-09-07',
    scenarioRole: 'site',
    sort: -3,
    modelRev: 5,
    aerial: 'sat93_aerial.png',
    projectFlags: ['rev 5: plan sheet overlays added; every storm, sewer, water and fire line, the electrical banks (3 profiled, 2 yard runs, 5 capped road crossings, 5 reserve stub-outs, lift station and guard house feeds) and 8 telecom duct banks traced as their own alignments on the IFC profiles, through independent audit and fix rounds', 'base set: civil IFC 07 Sep 2026 (the IFB of 29 Apr 2026 differs in the sewer: lift station, force main WW-E)', 'telecom bank conduit counts are not on the civil set: outside size only', 'building pad carries no section (slab by others): cut and fill at the pad is to FFE 1057.75', 'silt fence, curb types, bollards and riprap are not quantified', 'logistics plan is a Turner working copy (08/31/26), not to scale: gate and yard positions approx.'],
    extraFlags: [],
  },
  {
    // AUS02 DC: Rowan Digital Infrastructure, 1707 Bob White Rd, Temple TX (Langan civil, HITT GC; 90% Issued For Permit
    // set dated 07/23/2026, 92 civil sheets with no text layer and no civil CAD). Contours read from the boxed labels;
    // existing ground is USGS 3DEP lidar. First in the job list.
    key: 'aus02',
    file: 'aus02.json',
    projectId: 'proj-aus02-dc',
    projectName: 'AUS02 DC - Rowan data center',
    location: 'Temple TX (Bell County)',
    versionId: 'ew-aus02',
    scenarioKey: 'ifp-2026-07-23',
    scenarioRole: 'site',
    sort: -2,
    // modelRev 8 (2026-12-17): water moved around the duct banks (printed crossing inverts on CU211-CU219, WPM 12 in clear elsewhere), banks never bent; duct bank pull sections and proposed pull points (3D only; takeoff unchanged).
    modelRev: 8,
    aerial: 'aus02_aerial.png',
    projectFlags: ['plans only: the PDF has no text layer and there is no civil CAD; CG100 placed on Texas Central grid (EPSG:2277) by its existing contours against lidar, 5 ft cells', 'existing ground is USGS 3DEP lidar from before AUS01 work: get a current topo (AUS01 stockpile of 1,490,400 CY)', 'finish surface from OCR of the contour labels: against 217 plan spot grades median +0.03 ft, about 78% within 0.5 ft', 'Storm Basin 2 modelled from plan values (CG200 would not tie): bottom 515.2, 3:1 sides to 520.5', 'north berm: west half (BG100) added at the 613 crest, tied as the sister viewport of BG100-1 at 60 scale; most of the fill increase from rev 1', 'geotech pad prep (6-7 ft imported select fill) applied to the building and the WHOLE gravel yard: confirm scope', 'utilities in plan and 3D: storm Lines A, B, C traced pipe by pipe into the basin headwalls and all 19 duct banks traced as their own alignments (lengths within 0.3% of the profiles, 2B/2R within 4%), each set on its own drawn profile on CU211-CU227 (bank top and bottom read off the vector profile by station; within 0.06 ft of every printed vault invert checked on all 19 banks); traced LF against the bid: electric 23,201 vs 23,181, telecom 4,952 vs 4,948, fiber 4,560 vs 4,552 (bid unchanged); conduit rows and columns are not printed (only the envelopes and the fiber (96) 4 in); storm laterals: Roof Drain Lines A-D and the Dock Drain each traced on DR200 from the trunk structure they drain into (within 2.5% of their printed lengths, LF matches the bid by size); four unlabelled storm pieces drawn pale for a scope check; water: each fire and domestic main traced on CW200 as one route from the AUS01 tie-ins and checked against its profile (all within 0.2%), with 19 hydrant leads (336 ft against 335 LF), the 6 in PVC branch, FDC and stub-outs; four unlabelled W lines (about 3,360 ft) are drawn pale as unconfirmed domestic services, not in the bid (RFI); sanitary: Line B, laterals D-M, mechanical connections 1-3 and Force Main Line A each traced on SSW110 as its own alignment (all within 0.4% of their profiles) and set on the printed inverts by station', 'missing sheets: CG105, CG109', 'duct banks and water (rev 8): no duct bank is bent for water; water crossings set to the 34 inverts printed on the duct bank profiles CU211-CU219, and lowered by WPM with 45 deg bends only where those give under 12 in clear (about 121 LF, drawn as WPM adjustments); Fire Water Line C moved 2.3 ft in plan past the outside of the 4R corner. Pull sections: Electric Line 1B 17+15-25+81 (315 deg) and 3B 1+00-7+55 (451 deg) are over 270 deg, each with a proposed pull point (WPM, not on plans, not in bid); 1R, 2R and 3R first sections total 268-271 deg, at the limit'],
    extraFlags: [],
  },
  {
    // Tesla DC: WPM job 26-34, Giga Texas Site 14 (Cortex 2 DC2 with the AWTF and reclaimed water storage tanks).
    // A utilities model from the Site 14 CAD: pipe depths from the as-built survey shots, storm at typical plan cover.
    // No existing ground in the CAD, so no earthwork. sort -1 puts it first in the job list.
    key: 'tesla-dc',
    file: 'tesla_dc.json',
    projectId: 'proj-tesla-dc-site14',
    projectName: 'Tesla DC - Giga Texas Site 14, Cortex 2 DC2 with AWTF and Reclaimed Water Storage Tanks',
    location: 'Austin TX (Travis County)',
    versionId: 'ew-tesla-dc',
    scenarioKey: 'site14-cad',
    scenarioRole: 'site',
    sort: -1,
    modelRev: 2,
    aerial: 'tesla_dc_aerial.png',
    projectFlags: ['utilities model: the CAD has no existing ground, so existing = finish grade and earthwork is zero', 'shows all of Site 14 as drawn, not the WO2 contract scope', 'water, reclaimed, process and wastewater depths from as-built top-of-pipe shots where they sit on the line; the rest at assumed cover', 'storm sizes from the CAD pipe-wall lines; storm depths at typical plan cover, not the labelled inverts', 'the clash check reflects assumed depths: places to look, not findings', 'duct banks: WRF-ELEC-1, -3 and -4 at the cooling tower (395 LF) set on their printed profile C-660-01 (conduit flowlines by station; vaults tied to the CAD by rim elevation; cover matches the printed 1.8-2.0 ft); WRF-ELEC-2, 2A and 2B could not be tied to the CAD and the other 8,561 LF of banks have no profile in the set (marked reference only / by others), so they stay at an assumed 3 ft cover'],
    extraFlags: [],
  },
];

// Jobs taken off the studio. The import soft-deletes the version and its project (deleted_at, logged in activity_log),
// so a database that already holds them stops listing them; restore() brings one back.
const RETIRED_JOBS = [
  { versionId: 'ew-dunant', projectId: 'proj-dunant', reason: 'McKinney Dunant Union removed from the studio on 2026-12-15 at the estimator\'s request' },
  { versionId: 'ew-sparks-basin', projectId: 'proj-sparks-basin', reason: 'Sparks Basin (El Paso County bid 27-001) archived on 2026-12-15 at the estimator\'s request' },
];

module.exports = { STUDIO_JOBS, RETIRED_JOBS, BUCEES_PROJECT_ID, INNOVATION_REF_FLAG };
