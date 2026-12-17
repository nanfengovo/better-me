/** Apply each pattern only to the stated visible page scope. */
export const JD_LOGIN_TITLE = /^(?:(?:用户|账号|帐号|会员)?登录|sign[ -]?in|log[ -]?in)(?:\s*(?:[|·:：_—-]|$))/i;
export const JD_VERIFICATION_TITLE = /^(?:安全验证|访问验证|人机验证|验证码|security verification|just a moment|access denied|robot check)(?:\s|[|·:：_—-]|$)/i;
export const JD_LOGIN_PREFIX = /^(?:请先登录|请登录后查看|登录后查看|sign in to continue)/i;
export const JD_VERIFICATION_PREFIX = /^(?:请完成(?:安全|访问|人机)验证|请(?:输入|填写)验证码|verify (?:that )?you are human|checking your browser)/i;
export const JD_LOGIN_PROMPT = /请先登录|请登录后|登录后(?:查看|浏览|继续)|sign in to (?:view|continue|see)|join to (?:view|see)/i;
export const JD_VERIFICATION_PROMPT = /请.{0,15}(?:安全验证|人机验证|访问验证|验证码)|完成.{0,8}(?:安全验证|人机验证)|拖动.{0,12}滑块|verify.{0,25}(?:human|identity)|checking your browser|security verification|安全中心发现您的.{0,20}(?:账号|帐号|IP)/i;
export const JD_LOGIN_DIALOG = /请先登录|请登录|登录后查看|sign in to (?:view|continue|see)|join to (?:view|see)/i;
export const JD_VERIFICATION_DIALOG = /安全验证|人机验证|访问验证|验证码|拖动.{0,12}滑块|verify.{0,25}(?:human|identity)|security verification/i;
export const JD_PLATFORM_LIMIT_PROMPT = /访问受限|请求过于频繁|access denied|too many requests|unusual traffic/i;
export const JD_VERIFICATION_PATH = /(?:^|\/)(?:verify|security-check|captcha)(?:[/.]|$)|^\/web\/passport\/zp\/security\.html$|^\/page\/liepin\/captchaPage_ip_PC$/i;
export const JD_LOGIN_PATH = /(?:^|\/)(?:login|toLogin|authwall|checkpoint)(?:[/.]|$)|^\/web\/user(?:\/|$)/i;
