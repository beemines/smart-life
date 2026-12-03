package com.bee.smartlife.checkout;

import com.bee.smartlife.security.ApiException;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;
import java.util.List;
import java.util.TreeSet;

/** Reject fractional JSON numbers instead of Jackson's permissive long coercion. */
public final class CheckoutRequests {
  private CheckoutRequests() {}
  public static long number(JsonNode body,String key) {
    JsonNode n=body==null?null:body.get(key);
    if(n==null || !(n.isIntegralNumber()&&n.canConvertToLong() || n.isTextual()&&n.asText().matches("[0-9]{1,19}")))throw ApiException.badRequest(key+"必须为整数");
    try{return n.isTextual()?Long.parseLong(n.asText()):n.longValue();}catch(Exception e){throw ApiException.badRequest(key+"超出范围");}
  }
  public static Long optionalId(JsonNode body,String key){return body==null||!body.hasNonNull(key)?null:number(body,key);}
  static List<Long> voucherIds(JsonNode body){
    if(body==null||!body.hasNonNull("voucherIds")){
      Long legacy=optionalId(body,"voucherId");
      if(legacy==null)return List.of();
      if(legacy<=0)throw ApiException.badRequest("代金券编号不正确");
      return List.of(legacy);
    }
    var ids=body.get("voucherIds");
    if(body.hasNonNull("voucherId")||!ids.isArray()||ids.size()>3)throw ApiException.badRequest("每单最多选择三张代金券，请勿混用单券与多券参数");
    var unique=new TreeSet<Long>();
    for(var id:ids){
      if(!id.isTextual()||!id.asText().matches("[1-9][0-9]{0,18}"))throw ApiException.badRequest("代金券编号须为正整数文本");
      long parsed;
      try{parsed=Long.parseLong(id.asText());}catch(NumberFormatException ex){throw ApiException.badRequest("代金券编号超出范围");}
      if(!unique.add(parsed))throw ApiException.badRequest("代金券不能重复选择");
    }
    // Canonical order is also the DB row-lock order, independent of price calculation order.
    return List.copyOf(unique);
  }
  public static String text(JsonNode body,String key,int max){
    JsonNode n=body==null?null:body.get(key);
    if(n==null||!n.isTextual()||n.asText().isBlank()||n.asText().length()>max)throw ApiException.badRequest(key+"不正确");
    return n.asText().trim();
  }
  public static String key(JsonNode body){String k=text(body,"requestKey",64);if(!k.matches("[a-zA-Z0-9_-]{8,64}"))throw ApiException.badRequest("requestKey不正确");return k;}
  public static boolean flag(JsonNode body,String key){
    if(!body.hasNonNull(key))return false;
    if(!body.get(key).isBoolean())throw ApiException.badRequest(key+"必须为布尔值");
    return body.get(key).booleanValue();
  }
  public static Instant instant(JsonNode body,String key){
    try{return Instant.parse(text(body,key,40));}catch(Exception e){throw ApiException.badRequest(key+"必须包含UTC时区");}
  }
  public static void money(long total,long excluded){
    if(total<1||total>100000000||excluded<0||excluded>total)throw ApiException.badRequest("消费金额或不参与优惠金额不正确");
  }
}
