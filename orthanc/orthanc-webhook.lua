-- Orthanc -> RIS auto-push webhook.
--
-- When a study has been "stable" for StableAge seconds (see orthanc.json) it is complete: the scanner has
-- stopped sending instances. This script then POSTs a small JSON summary to the RIS backend, which creates
-- (or updates) the matching case so it shows up in the Staff and Doctor worklists with no manual upload.
--
-- Configuration comes from the container environment (set in docker-compose.yml):
--   BACKEND_WEBHOOK_URL      e.g. http://host.docker.internal:3001/api/dicom/webhook
--   ORTHANC_WEBHOOK_SECRET   must equal ORTHANC_WEBHOOK_SECRET of the backend (sent as X-Webhook-Secret)

local DEFAULT_URL = 'http://host.docker.internal:3001/api/dicom/webhook'
local MAX_ATTEMPTS = 3

-- DICOM modality codes the RIS reports on, in priority order (a study can mix e.g. CT + SR/PT series).
local SUPPORTED = { MR = 'MRI', CT = 'CT', CR = 'XRAY', DX = 'XRAY' }
local MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4'
local ENHANCED_MR_IMAGE_STORAGE = MR_IMAGE_STORAGE .. '.1'
local LEGACY_CONVERTED_ENHANCED_MR_IMAGE_STORAGE = MR_IMAGE_STORAGE .. '.4'

local function trim(s)
  if s == nil then return nil end
  s = tostring(s):gsub('^%s+', ''):gsub('%s+$', '')
  if s == '' then return nil end
  return s
end

-- "Family^Given^^^" (DICOM person name) -> "Family Given"; ignores ideographic/phonetic "=" groups.
local function cleanName(value)
  value = trim(value)
  if value == nil then return nil end
  value = value:match('^([^=]*)') or value
  value = value:gsub('%^+', ' '):gsub('%s+', ' ')
  return trim(value)
end

local function firstValue(value)
  value = trim(value)
  if value == nil then return nil end
  return trim(value:match('^([^\\]*)'))
end

-- Whole years between a DICOM date (YYYYMMDD) and a reference date; nil when the birth date is unusable.
local function ageFromBirthDate(birthDate, referenceDate)
  birthDate = trim(birthDate)
  if birthDate == nil or #birthDate < 8 then return nil end
  local by, bm, bd = birthDate:match('^(%d%d%d%d)(%d%d)(%d%d)')
  if by == nil then return nil end
  by, bm, bd = tonumber(by), tonumber(bm), tonumber(bd)

  local ry, rm, rd
  referenceDate = trim(referenceDate)
  if referenceDate ~= nil then
    ry, rm, rd = referenceDate:match('^(%d%d%d%d)(%d%d)(%d%d)')
    ry, rm, rd = tonumber(ry), tonumber(rm), tonumber(rd)
  end
  if ry == nil then
    local ok, now = pcall(os.date, '*t')
    if not ok or type(now) ~= 'table' then return nil end
    ry, rm, rd = now.year, now.month, now.day
  end

  local age = ry - by
  if rm < bm or (rm == bm and rd < bd) then age = age - 1 end
  if age < 0 or age > 130 then return nil end
  return age
end

-- DICOM PatientAge ("045Y", "018M", ...) as a fallback when there is no birth date.
local function ageFromAgeTag(value)
  value = trim(value)
  if value == nil then return nil end
  local years = value:match('^(%d+)Y$')
  if years ~= nil then
    years = tonumber(years)
    if years <= 130 then return years end
  end
  if value:match('^%d+[MWD]$') then return 0 end
  return nil
end

local function safeGetJson(path)
  local ok, result = pcall(function() return ParseJson(RestApiGet(path)) end)
  if ok and type(result) == 'table' then return result end
  print('[ris-webhook] GET ' .. path .. ' failed: ' .. tostring(result))
  return nil
end

local function pickModality(seriesList, simple)
  for _, series in ipairs(seriesList or {}) do
    local code = series.MainDicomTags and trim(series.MainDicomTags.Modality)
    if code ~= nil and SUPPORTED[code:upper()] ~= nil then
      return SUPPORTED[code:upper()], code:upper()
    end
  end
  local code = trim(simple and simple.Modality)
  if code ~= nil and SUPPORTED[code:upper()] ~= nil then
    return SUPPORTED[code:upper()], code:upper()
  end
  -- Multi-frame MR normally has Modality=MR too. If unavailable, the SOP class can identify it.
  local sop = trim(simple and simple.SOPClassUID)
  if sop == MR_IMAGE_STORAGE or sop == ENHANCED_MR_IMAGE_STORAGE or sop == LEGACY_CONVERTED_ENHANCED_MR_IMAGE_STORAGE then
    return 'MRI', 'MR'
  end
  return nil, code
end

local function pickBodyPart(seriesList, simple)
  for _, series in ipairs(seriesList or {}) do
    local part = series.MainDicomTags and trim(series.MainDicomTags.BodyPartExamined)
    if part ~= nil then return part end
  end
  return trim(simple and simple.BodyPartExamined)
end

function OnStableStudy(studyId, tags, metadata)
  local url = trim(os.getenv('BACKEND_WEBHOOK_URL')) or DEFAULT_URL
  local secret = os.getenv('ORTHANC_WEBHOOK_SECRET')
  if secret == nil or secret == '' then
    print('[ris-webhook] ORTHANC_WEBHOOK_SECRET is not set: study ' .. studyId .. ' was NOT pushed to the RIS.')
    return
  end

  tags = tags or {}
  local seriesList = safeGetJson('/studies/' .. studyId .. '/series') or {}
  local stats = safeGetJson('/studies/' .. studyId .. '/statistics') or {}

  -- Tags that are not "main" DICOM tags (referring physician, phone, ...) come from the first instance.
  local simple = {}
  local instances = safeGetJson('/studies/' .. studyId .. '/instances')
  if instances ~= nil and instances[1] ~= nil and instances[1].ID ~= nil then
    simple = safeGetJson('/instances/' .. instances[1].ID .. '/simplified-tags') or {}
  end

  local modality, rawModality = pickModality(seriesList, simple)
  local birthDate = tags.PatientBirthDate or simple.PatientBirthDate
  local studyDate = tags.StudyDate or simple.StudyDate

  local payload = {
    orthancStudyId = studyId,
    studyInstanceUid = trim(tags.StudyInstanceUID or simple.StudyInstanceUID),
    patientName = cleanName(tags.PatientName or simple.PatientName),
    patientId = trim(tags.PatientID or simple.PatientID),
    patientAge = ageFromBirthDate(birthDate, studyDate) or ageFromAgeTag(simple.PatientAge),
    patientGender = trim(tags.PatientSex or simple.PatientSex),
    patientPhone = firstValue(simple.PatientTelephoneNumbers),
    modality = modality or rawModality,
    bodyPart = pickBodyPart(seriesList, simple),
    studyDescription = trim(tags.StudyDescription or simple.StudyDescription),
    referringDoctor = cleanName(tags.ReferringPhysicianName or simple.ReferringPhysicianName),
    seriesCount = stats.CountSeries,
    instanceCount = stats.CountInstances,
  }

  if payload.studyInstanceUid == nil then
    print('[ris-webhook] study ' .. studyId .. ' has no StudyInstanceUID: skipped.')
    return
  end

  local body = DumpJson(payload, true)
  local headers = { ['Content-Type'] = 'application/json', ['X-Webhook-Secret'] = secret }

  for attempt = 1, MAX_ATTEMPTS do
    local ok, result = pcall(HttpPost, url, body, headers)
    -- Orthanc's Lua HTTP helper can return nil on a failed request without throwing.
    if ok and result ~= nil then
      print('[ris-webhook] study ' .. studyId .. ' (' .. tostring(payload.modality) .. ') pushed to ' .. url)
      return
    end
    print('[ris-webhook] attempt ' .. attempt .. '/' .. MAX_ATTEMPTS .. ' failed for study ' .. studyId)
  end
  -- Orthanc only fires OnStableStudy again if new instances arrive; the case can still be created by a
  -- staff ZIP upload, or by re-sending the study from the scanner.
  print('[ris-webhook] giving up on study ' .. studyId .. ' after ' .. MAX_ATTEMPTS .. ' attempts.')
end
