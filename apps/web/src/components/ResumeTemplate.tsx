/** @jsxRuntime automatic */
import { memo, useMemo, type CSSProperties } from "react";
import { getResumeLayout, getResumeThemeCssVariables, resolveResumeTheme, getResumeSectionOrder, type ProjectedResume, type ResumeSectionId, type TextStyleRange, hasTerminalPunctuation } from "@better-me/core";
import { RichResumeText } from "./RichResumeText";
import { CareerReviewField } from "./CareerReviewSurface";

import { getResumeTemplate, type ResumeTemplateId } from "./template-catalog";
import { getResumeThemeCompatibility } from "./resume-theme-compatibility";
import { safeHref as baseSafeHref, safeImageSrc } from "../lib/safe-href";
export { RESUME_TEMPLATES, resolveResumeTemplate, type ResumeTemplateId } from "./template-catalog";

type Props = { resume: ProjectedResume; templateId: ResumeTemplateId; showAvatar?: boolean; decorative?: boolean };
type Experience = ProjectedResume["experiences"][number];

function safeHref(url: string) { return baseSafeHref(url, { allowMailtoTel: true }); }
function previewAnchor(value: string, decorative: boolean) { return decorative ? {} : { "data-preview-anchor": value }; }

function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function styleRangesEqual(a: TextStyleRange[] | undefined, b: TextStyleRange[] | undefined): boolean {
  if (a === b) return true;
  if (!a?.length && !b?.length) return true;
  if (!a || !b || a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function linksEqual(
  a: ProjectedResume["profile"]["links"],
  b: ProjectedResume["profile"]["links"],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.label !== b[i]!.label || a[i]!.url !== b[i]!.url) return false;
  }
  return true;
}

function claimsEqual(a: Experience["claims"], b: Experience["claims"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id || a[i]!.text !== b[i]!.text) return false;
  }
  return true;
}

function formatProfileLinkText(link: { label: string; url: string }, hasSafeHref: boolean): string {
  const label = link.label.trim();
  const url = hasSafeHref ? link.url.trim() : "";
  if (!url) return label;
  if (!label) return url;
  if (label === url || label.includes(url)) return label;
  return `${label}: ${url}`;
}

const ContactDetails = memo(
  function ContactDetails({
    location,
    education,
    phone,
    email,
    links: rawLinks,
    locale,
    decorative,
    separator,
  }: {
    location?: string;
    education?: string;
    phone?: string;
    email?: string;
    links: ProjectedResume["profile"]["links"];
    locale: ProjectedResume["locale"];
    decorative: boolean;
    separator: string;
  }) {
    const details = (
      [
        { field: "location", text: location, href: "" },
        { field: "education", text: education, href: "" },
        { field: "phone", text: phone, href: phone ? safeHref(`tel:${phone.replace(/[^\d+]/g, "")}`) : "" },
        { field: "email", text: email, href: email ? safeHref(`mailto:${email.trim()}`) : "" },
      ] as const
    ).filter((detail) => Boolean(detail.text));
    const links = rawLinks.flatMap((link, index) => {
      const href = safeHref(link.url);
      const text = formatProfileLinkText(link, Boolean(href));
      return text ? [{ key: `${link.url}-${index}`, href, text }] : [];
    });
    return <div className="resume-contact">
      {details.length > 0 && <p className="resume-contact-details">{details.map((detail, index) => <span key={detail.field}>{index > 0 && separator}{!decorative && detail.href ? <a href={detail.href} {...previewAnchor(`profile:${detail.field}`, decorative)}>{detail.text}</a> : <span {...previewAnchor(`profile:${detail.field}`, decorative)}>{detail.text}</span>}</span>)}</p>}
      {links.length > 0 && <ul className="resume-links" {...previewAnchor("profile:links", decorative)} aria-label={locale === "en" ? "Links" : "相关链接"}>
        {links.map((link) => <li key={link.key}>{decorative || !link.href ? <span>{link.text}</span> : <a href={link.href} target="_blank" rel="noreferrer">{link.text}</a>}</li>)}
      </ul>}
    </div>;
  },
  (prev, next) =>
    prev.location === next.location &&
    prev.education === next.education &&
    prev.phone === next.phone &&
    prev.email === next.email &&
    prev.locale === next.locale &&
    prev.decorative === next.decorative &&
    prev.separator === next.separator &&
    linksEqual(prev.links, next.links),
);

const ResumeHeaderBlock = memo(
  function ResumeHeaderBlock({
    profile,
    locale,
    displayNameRanges,
    headlineRanges,
    avatarVisible,
    safeAvatarUrl,
    decorative,
    separator,
  }: {
    profile: ProjectedResume["profile"];
    locale: ProjectedResume["locale"];
    displayNameRanges?: TextStyleRange[];
    headlineRanges?: TextStyleRange[];
    avatarVisible: boolean;
    safeAvatarUrl?: string;
    decorative: boolean;
    separator: string;
  }) {
    const isEnglish = locale === "en";
    return (
      <header className={`resume-header${avatarVisible ? " has-avatar" : ""}`} {...previewAnchor("profile", decorative)}>
        <div className="resume-identity">
          <h1 {...previewAnchor("profile:displayName", decorative)}>
            <RichResumeText text={profile.displayName} ranges={displayNameRanges} />
          </h1>
          {profile.headline && (
            <p className="resume-headline" {...previewAnchor("profile:headline", decorative)}>
              <CareerReviewField target={{kind:"profile_headline", locale}} original={profile.headline}>
                <RichResumeText text={profile.headline} ranges={headlineRanges} />
              </CareerReviewField>
            </p>
          )}
        </div>
        <ContactDetails
          location={profile.location}
          education={profile.education}
          phone={profile.phone}
          email={profile.email}
          links={profile.links}
          locale={locale}
          decorative={decorative}
          separator={separator}
        />
        {avatarVisible && safeAvatarUrl && (
          <img
            className="resume-avatar"
            {...previewAnchor("profile:photo", decorative)}
            src={safeAvatarUrl}
            alt={decorative ? "" : isEnglish ? `${profile.displayName} portrait` : `${profile.displayName}的照片`}
          />
        )}
      </header>
    );
  },
  (prev, next) =>
    prev.profile.displayName === next.profile.displayName &&
    prev.profile.headline === next.profile.headline &&
    prev.profile.location === next.profile.location &&
    prev.profile.education === next.profile.education &&
    prev.profile.phone === next.profile.phone &&
    prev.profile.email === next.profile.email &&
    linksEqual(prev.profile.links, next.profile.links) &&
    prev.locale === next.locale &&
    prev.avatarVisible === next.avatarVisible &&
    prev.safeAvatarUrl === next.safeAvatarUrl &&
    prev.decorative === next.decorative &&
    prev.separator === next.separator &&
    styleRangesEqual(prev.displayNameRanges, next.displayNameRanges) &&
    styleRangesEqual(prev.headlineRanges, next.headlineRanges),
);

// Re-exported for existing imports; the rule lives in @better-me/core.
export { hasTerminalPunctuation };

function isProseKeywordList(items: readonly string[]): boolean {
  return items.some((item) => {
    const trimmed = item.trim();
    return (
      hasTerminalPunctuation(trimmed) ||
      trimmed.length > 26 ||
      /^[\u4e00-\u9fa5A-Za-z0-9+/&\s]{2,14}[:：]\s*\S/.test(trimmed)
    );
  });
}

const ProfileSummary = memo(
  function ProfileSummary({
    targetRoles,
    traits,
    locale,
    decorative,
  }: {
    targetRoles: readonly string[];
    traits: readonly string[];
    locale: ProjectedResume["locale"];
    decorative: boolean;
  }) {
    const isEnglish = locale === "en";
    if (!targetRoles.length && !traits.length) return null;
    const targetRolesProse = isProseKeywordList(targetRoles);
    const traitsProse = isProseKeywordList(traits);
    return <div className="resume-summary" data-section="summary" {...previewAnchor("section:summary", decorative)}>
      {targetRoles.length > 0 && <section className="resume-section resume-summary-section" data-summary-part="target-roles" {...previewAnchor("profile:targetRoles", decorative)}><h2>{isEnglish ? "Target Roles" : "目标方向"}</h2><ul className="resume-keywords" data-prose={targetRolesProse ? "true" : undefined}>{targetRoles.map((role, index) => <li key={index} data-after-sentence={index > 0 && hasTerminalPunctuation(targetRoles[index - 1]!) ? "true" : undefined} data-sentence-end={hasTerminalPunctuation(role) ? "true" : undefined}>{role}</li>)}</ul></section>}
      {traits.length > 0 && <section className="resume-section resume-summary-section" data-summary-part="traits" {...previewAnchor("profile:traits", decorative)}><h2>{isEnglish ? "Key Competencies" : "核心优势与专长"}</h2><ul className="resume-keywords" data-prose={traitsProse ? "true" : undefined}>{traits.map((trait, index) => <li key={index} data-after-sentence={index > 0 && hasTerminalPunctuation(traits[index - 1]!) ? "true" : undefined} data-sentence-end={hasTerminalPunctuation(trait) ? "true" : undefined}>{trait}</li>)}</ul></section>}
    </div>;
  },
  (prev, next) =>
    prev.locale === next.locale &&
    prev.decorative === next.decorative &&
    stringArrayEqual(prev.targetRoles, next.targetRoles) &&
    stringArrayEqual(prev.traits, next.traits),
);

const SkillsSection = memo(
  function SkillsSection({
    skills,
    locale,
    decorative,
  }: {
    skills: readonly string[];
    locale: ProjectedResume["locale"];
    decorative: boolean;
  }) {
    if (!skills.length) return null;
    const en = locale === "en";
    return (
      <section className="resume-section" data-section="skills" {...previewAnchor("section:skills", decorative)}>
        <h2>{en ? "Technical Skills" : "专业技能"}</h2>
        <ul className="resume-keywords resume-skill-list">
          {skills.map((skill) => <li key={skill}>{skill}</li>)}
        </ul>
      </section>
    );
  },
  (prev, next) =>
    prev.locale === next.locale &&
    prev.decorative === next.decorative &&
    stringArrayEqual(prev.skills, next.skills),
);

const SUBHEADING_CLAIM_RE = /^(?:内容|主要内容|工作内容|项目内容|个人职责|主要职责|职责描述|岗位职责|核心职责|工作职责|业绩|主要业绩|工作业绩|项目业绩|成果|主要成果|项目成果)\s*[:：]?$/;
const PROJECT_TITLE_CLAIM_RE = /^(?:核心项目|项目名称|所属项目)\s*[:：]\s*.+/;
const META_CLAIM_RE = /^(?:项目背景|项目描述|项目简介|技术栈|开发工具|代码库|仓库地址)\s*[:：]\s*.+/;

function isWrappedContinuation(prevText: string | undefined, text: string): boolean {
  if (!prevText) return false;
  const prev = prevText.trim();
  const curr = text.trim();
  if (!prev || !curr || curr.length > 16) return false;
  if (SUBHEADING_CLAIM_RE.test(prev) || SUBHEADING_CLAIM_RE.test(curr) || PROJECT_TITLE_CLAIM_RE.test(curr) || META_CLAIM_RE.test(curr)) return false;
  if (/[。！？；.!?;:：）》”"]$/.test(prev)) return false;
  return /^[a-zA-Z0-9\u4e00-\u9fa5]+[。！？；.!?;]?$/.test(curr);
}

type ClassifiedClaim = {
  claim: Experience["claims"][number];
  className: string;
  emptySubheading: boolean;
  continuations: Experience["claims"][number][];
};

function classifyExperienceClaims(claims: Experience["claims"]): ClassifiedClaim[] {
  let underSubheading = false;
  const result: ClassifiedClaim[] = [];
  for (let index = 0; index < claims.length; index++) {
    const claim = claims[index]!;
    const text = claim.text.trim();
    if (SUBHEADING_CLAIM_RE.test(text)) {
      underSubheading = true;
      const next = claims[index + 1]?.text.trim();
      const emptySubheading = !next || SUBHEADING_CLAIM_RE.test(next);
      result.push({ claim, className: "resume-claim-subheading", emptySubheading, continuations: [] });
      continue;
    }
    if (PROJECT_TITLE_CLAIM_RE.test(text)) {
      result.push({ claim, className: "resume-claim-project-title", emptySubheading: false, continuations: [] });
      continue;
    }
    const prev = claims[index - 1]?.text;
    const prevEntry = result[result.length - 1];
    if (prevEntry && prevEntry.className !== "resume-claim-subheading" && isWrappedContinuation(prev, text)) {
      prevEntry.continuations.push(claim);
      continue;
    }
    if (META_CLAIM_RE.test(text)) {
      result.push({ claim, className: `resume-claim-meta${underSubheading ? " is-child" : ""}`, emptySubheading: false, continuations: [] });
      continue;
    }
    result.push({ claim, className: underSubheading ? "resume-claim-child" : "resume-claim-item", emptySubheading: false, continuations: [] });
  }
  return result;
}

const ExperienceItemCard = memo(
  function ExperienceItemCard({
    experience,
    kind,
    locale,
    textStyles,
    plain,
    decorative,
    roleFirst,
    dateFirst,
  }: {
    experience: Experience;
    kind: "experience" | "projects" | "education";
    locale: ProjectedResume["locale"];
    textStyles: ProjectedResume["textStyles"];
    plain: boolean;
    decorative: boolean;
    roleFirst: boolean;
    dateFirst: boolean;
  }) {
    const isEnglish = locale === "en";
    const name = kind === "projects" ? experience.projectName || experience.org : experience.org;
    const end = experience.end ?? (isEnglish ? "Present" : "至今");
    const dates = (experience.start || experience.end) && <p className="resume-dates">{[experience.start, end].filter(Boolean).join(" – ")}</p>;
    const classifiedClaims = classifyExperienceClaims(experience.claims);
    const renderClaim = (claim: Experience["claims"][number]) => (
      <CareerReviewField target={{kind:"claim_text", locale, experienceId:experience.id, claimId:claim.id}} original={claim.text}>
        <RichResumeText text={claim.text} ranges={textStyles?.[`claim:${claim.id}:${locale}`]} />
      </CareerReviewField>
    );
    return <div className="resume-experience" {...previewAnchor(`experience:${experience.id}`, decorative)}>
      <div className="resume-experience-heading">{dateFirst && dates}<h3>{roleFirst && experience.title ? <><span className="resume-role resume-role-name">{experience.title}</span><span className="resume-role-separator">, </span><span className="resume-organization">{name}</span></> : <><span className="resume-organization">{name}</span>{experience.title && <span className="resume-role"><span className="resume-role-separator"> · </span><span className="resume-role-name">{experience.title}</span></span>}</>}</h3>{!dateFirst && dates}</div>
      {kind === "experience" && experience.projectName && <p className="resume-project-name">{isEnglish ? "Project: " : "项目："}{experience.projectName}</p>}
      {experience.url && <p className="resume-experience-url">{decorative ? <span>{plain ? experience.url : `${isEnglish ? "Link" : "相关链接"}: ${experience.url}`}</span> : <a href={safeHref(experience.url)} target="_blank" rel="noreferrer">{plain ? experience.url : `${isEnglish ? "Link" : "相关链接"}: ${experience.url}`}</a>}</p>}
      {experience.techStack.length > 0 && <p className="resume-tech"><strong>{isEnglish ? "Technologies: " : "技术栈："}</strong>{experience.techStack.join(" · ")}</p>}
      {classifiedClaims.length > 0 && <ul className="resume-claims">{classifiedClaims.map(({ claim, className, emptySubheading, continuations }) => (
        <li key={claim.id} className={className} data-empty-subheading={emptySubheading ? "true" : undefined} {...previewAnchor(`claim:${claim.id}`, decorative)}>
          {renderClaim(claim)}
          {continuations.map(cont => <span key={cont.id} className="resume-claim-continuation-inline" {...previewAnchor(`claim:${cont.id}`, decorative)}>
            {/^[a-zA-Z0-9]/.test(cont.text.trim()) && /[a-zA-Z0-9]$/.test(claim.text.trim()) ? " " : ""}{renderClaim(cont)}
          </span>)}
        </li>
      ))}</ul>}
    </div>;
  },
  (prev, next) => {
    if (
      prev.kind !== next.kind ||
      prev.locale !== next.locale ||
      prev.plain !== next.plain ||
      prev.decorative !== next.decorative ||
      prev.roleFirst !== next.roleFirst ||
      prev.dateFirst !== next.dateFirst
    ) {
      return false;
    }
    const a = prev.experience;
    const b = next.experience;
    if (
      a.id !== b.id ||
      a.org !== b.org ||
      a.title !== b.title ||
      a.projectName !== b.projectName ||
      a.start !== b.start ||
      a.end !== b.end ||
      a.url !== b.url ||
      !stringArrayEqual(a.techStack, b.techStack) ||
      !claimsEqual(a.claims, b.claims)
    ) {
      return false;
    }
    if (prev.textStyles !== next.textStyles) {
      for (let i = 0; i < b.claims.length; i++) {
        const key = `claim:${b.claims[i]!.id}:${next.locale}`;
        if (!styleRangesEqual(prev.textStyles?.[key], next.textStyles?.[key])) {
          return false;
        }
      }
    }
    return true;
  },
);

const ExperienceSection = memo(function ExperienceSection({
  title,
  experiences,
  kind,
  educationSummary,
  locale,
  textStyles,
  plain,
  decorative,
  roleFirst,
  dateFirst,
}: {
  title: string;
  experiences: Experience[];
  kind: "experience" | "projects" | "education";
  educationSummary?: string;
  locale: ProjectedResume["locale"];
  textStyles: ProjectedResume["textStyles"];
  plain: boolean;
  decorative: boolean;
  roleFirst: boolean;
  dateFirst: boolean;
}) {
  if (!experiences.length && !(kind === "education" && educationSummary)) return null;
  return <section className="resume-section" data-section={kind} {...previewAnchor(`section:${kind}`, decorative)}>
    <h2>{title}</h2><div className="resume-experience-list">
      {kind === "education" && !experiences.length && <p {...previewAnchor("profile:education", decorative)}>{educationSummary}</p>}
      {experiences.map((experience) => (
        <ExperienceItemCard
          key={experience.id}
          experience={experience}
          kind={kind}
          locale={locale}
          textStyles={textStyles}
          plain={plain}
          decorative={decorative}
          roleFirst={roleFirst}
          dateFirst={dateFirst}
        />
      ))}
    </div>
  </section>;
});

function ResumeSection({ section, resume, plain, decorative, roleFirst, dateFirst }: { section: ResumeSectionId; resume: ProjectedResume; plain: boolean; decorative: boolean; roleFirst: boolean; dateFirst: boolean }) {
  if (resume.sectionVisibility?.[section] === false) return null;
  const en = resume.locale === "en";
  if (section === "summary") {
    return (
      <ProfileSummary
        targetRoles={resume.profile.targetRoles}
        traits={resume.profile.traits}
        locale={resume.locale}
        decorative={decorative}
      />
    );
  }
  if (section === "skills") {
    const skills = resume.skills ?? [...new Set(resume.experiences.flatMap((experience) => experience.techStack))];
    return <SkillsSection skills={skills} locale={resume.locale} decorative={decorative} />;
  }
  if (section === "custom") return null;
  const experiences = resume.experiences.filter((experience) => section === "experience" ? experience.type === "work" : section === "education" ? experience.type === "education" : experience.type === "opensource" || experience.type === "other");
  const title = section === "experience" ? en ? "Work Experience" : "工作经历" : section === "education" ? en ? "Education" : "教育背景" : en ? "Projects & Works" : "项目与作品经历";
  return (
    <ExperienceSection
      title={title}
      experiences={experiences}
      kind={section}
      educationSummary={section === "education" ? resume.educationSummary : undefined}
      locale={resume.locale}
      textStyles={resume.textStyles}
      plain={plain}
      decorative={decorative}
      roleFirst={roleFirst && section === "experience"}
      dateFirst={dateFirst}
    />
  );
}

const FONT_FAMILIES = {
  sans: '"Inter", "Microsoft YaHei", "PingFang SC", Arial, sans-serif',
  serif: '"Noto Serif SC", "Songti SC", SimSun, Georgia, serif',
  mono: '"Cascadia Code", "Microsoft YaHei", Consolas, monospace',
} as const;

export const ResumeTemplate = memo(function ResumeTemplate({ resume, templateId, showAvatar = true, decorative = false }: Props) {
  const isEnglish = resume.locale === "en";
  const plain = ["en-ats", "rendercv-engineeringresumes", "rendercv-sb2nov", "rendercv-ink"].includes(templateId);
  const attribution = getResumeTemplate(templateId).attribution;
  const roleFirst = ["rendercv-engineeringresumes", "rendercv-engineeringclassic", "rendercv-moderncv", "rendercv-sb2nov", "jsonresume-rickosborne"].includes(templateId);
  const separator = ["rendercv-sb2nov", "rendercv-harvard", "rendercv-opal"].includes(templateId) ? " • " : templateId === "rendercv-ember" ? " · " : ["rendercv-classic", "rendercv-moderncv", "rendercv-engineeringclassic"].includes(templateId) ? "   " : " | ";
  const safeAvatarUrl = safeImageSrc(resume.profile.avatarUrl);
  const avatarVisible = templateId !== "en-ats" && showAvatar && Boolean(safeAvatarUrl);
  const theme = useMemo(() => (resume.themeId ? resolveResumeTheme(resume) : undefined), [resume]);
  const layout = useMemo(() => theme?.layout ?? getResumeLayout(resume.layout), [theme, resume.layout]);
  const style = useMemo(() => ({
    "--resume-accent": layout.accentColor, "--resume-body-size": `${layout.bodyFontSize}pt`,
    "--resume-name-size": `${layout.nameFontSize}pt`, "--resume-heading-size": `${layout.headingFontSize}pt`,
    "--resume-line-height": layout.lineHeight, "--resume-section-spacing": `${layout.sectionSpacing}px`,
    "--resume-margin": `${layout.pageMargin}mm`, "--resume-font-family": FONT_FAMILIES[layout.fontFamily],
    "--resume-serif-family": isEnglish ? 'Georgia, "Times New Roman", serif' : '"Songti SC", SimSun, "Noto Serif SC", serif',
    fontFamily: theme ? "var(--resume-body-font)" : FONT_FAMILIES[layout.fontFamily], fontSize: `${layout.bodyFontSize}pt`, lineHeight: layout.lineHeight,
    padding: `${layout.pageMargin}mm`,
    ...(theme ? getResumeThemeCssVariables(resume, resume.locale) : {}),
  } as CSSProperties), [layout, isEnglish, theme, resume]);
  const sectionOrder = useMemo(() => getResumeSectionOrder(resume.sectionOrder), [resume.sectionOrder]);
  return <article className={`a4-sheet resume-sheet resume-document resume-template-${templateId}`} style={style} lang={isEnglish ? "en" : "zh-CN"} data-template={templateId}
    data-resume-theme={theme?.id} data-theme-decoration={theme ? getResumeThemeCompatibility(templateId).decoration : undefined}
    data-section-heading={theme?.tokens.decoration.sectionHeading} data-keyword-style={theme?.tokens.decoration.keywordStyle} data-divider-style={theme?.tokens.decoration.dividerStyle}>
    <ResumeHeaderBlock
      profile={resume.profile}
      locale={resume.locale}
      displayNameRanges={resume.textStyles?.[`profile:displayName:${resume.locale}`]}
      headlineRanges={resume.textStyles?.[`profile:headline:${resume.locale}`]}
      avatarVisible={avatarVisible}
      safeAvatarUrl={safeAvatarUrl}
      decorative={decorative}
      separator={separator}
    />
    <div className="resume-body">{sectionOrder.map((section) => <ResumeSection key={section} section={section} resume={resume} plain={plain} decorative={decorative} roleFirst={roleFirst} dateFirst={templateId === "rendercv-moderncv"} />)}</div>
    {attribution && <footer className="resume-template-attribution">{decorative ? <>{attribution.text} · {attribution.license}</> : <><a href={safeHref(attribution.url)} target="_blank" rel="noreferrer">{attribution.text}</a>{" · "}<a href={safeHref(attribution.licenseUrl)} target="_blank" rel="noreferrer">{attribution.license}</a></>}</footer>}
  </article>;
});
